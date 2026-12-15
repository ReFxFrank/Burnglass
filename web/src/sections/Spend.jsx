// =============================================================================
// sections/Spend.jsx — "Spend" (Observatory): spend-over-time chart (Daily |
// Cumulative), the By-source donut + table, and the Economics panel.
// OWNER: the Spend section engineer. Styles: ./Spend.css, scoped .sec-spend.
//
// PROPS (SectionProps — built in App.jsx):
//   id          'spend' — root <Section id={id} title="Spend" meta="<period> · <sources>">
//   data        payload; reads sourceMeta, estimatedSources, budget, anthropicApi,
//               allSources, totals{cost,messages,bySource} (the "All time" block)
//   period      label, key, cost, tokens, messages, liveCost, daily[]{date,total,
//               tokens,bySource{src:$}}, sources[], singleSource,
//               bySource{src:{cost,tokens,messages}},
//               cacheSavings{readTokens,saved,writePremium,net},
//               speedSpend{fast,standard,fastPremium} (may be undefined)
//   colorMap    colorMap.get(src) → 'var(--sN)' — the ONLY colours for sources
//   srcFilter   active filter → exports carry it (lib.exportHref)
//   (thresholds, notify, gfx, theme, onStopped, onPeriod, viewOnly, phone: unused —
//    nothing here POSTs; the Export links are plain GETs)
//
// LAYOUT: c-12 "Spend over time" (head stats, today strip + legend, Daily |
// Cumulative + Export, SpendChart from charts.jsx); then c-5 "By source"
// (donut + table + all-time) beside c-7 "Economics" (cache · fast · throughput,
// three columns split by hairlines; stacked in a narrow panel).
// =============================================================================
import { useState } from 'react';
import { Section, Panel, Menu, InfoTip, Swatch, Est, Seg, Stat, Arc, MBar } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { SpendChart, Sparkline, hasEstimatedSegments } from '../charts.jsx';
import {
  money, tokens, num, srcLabel, shortDate, localDateStr, exportHref, EXPORT_SETS,
  useMedia, BP, monthShort,
  displayCurrency, API_SOURCE, API_EST_TITLE, apiExcluded, estimatedIn, estSinceMap,
} from '../lib.js';
import './Spend.css';

// Same wording as the pre-redesign cache / fast-mode tooltips (these carry
// the corrected OpenAI cache-write rule — keep them in step with server.js).
const CACHE_INFO = 'Cache reads bill at a fraction of the input rate; cache writes bill above it (25% extra for the 5-minute TTL, 100% for the 1-hour TTL). Net is the read saving minus that write premium, priced per entry at each model’s own rate — so it can be negative when a window writes more cache than it reuses. Anthropic bills cache writes above input; OpenAI does too on models with a published cache-write price (GPT-6, 5.6 family, at 1.25×); Google bills none — each entry uses its own provider’s rule. Covers the sessions still in your logs — the long-window archive keeps day/model totals, not per-entry token types.';
const FAST_INFO = 'Fast mode bills at a higher per-token rate on the models that offer it. The premium is what those same messages would have cost at that model’s standard rate, subtracted from what they actually cost. Covers the sessions still in your logs — the long-window archive keeps day/model totals, not per-entry speed.';
const PATTERN_INFO = 'Peak = the most expensive single day in this window. The average spreads the window’s spend over its days so far (a calendar month counts only the days up to today); a day is active when it recorded any spend.';

// Per-period figures shared by the chart, the legend and the economics panel.
export function periodStats(period) {
  const days = period.daily || [];
  const today = localDateStr();
  const todayIdx = days.findIndex((d) => d.date === today);
  // days that have happened: a calendar month still carries its future days
  const past = days.filter((d) => d.date <= today);
  const elapsed = past.length || days.length;
  const active = past.filter((d) => d.total > 0).length;
  const avg = elapsed ? (period.cost || 0) / elapsed : 0;
  let peak = null;
  for (const d of days) if (d.total > 0 && (!peak || d.total > peak.total)) peak = d;
  return { days, todayIdx, elapsed, active, avg, peak };
}

function sourcesText(srcFilter, meta) {
  if (!srcFilter || !srcFilter.length) return 'all sources';
  if (srcFilter.length > 2) return srcFilter.length + ' sources';
  return srcFilter.map((s) => srcLabel(s, meta)).join(' + ');
}

function sharePct(v, total) {
  if (!(total > 0)) return '—';
  const p = (v / total) * 100;
  if (p <= 0) return '0%';
  if (p < 0.01) return '<0.01%';
  return p.toFixed(p < 1 ? 2 : 1) + '%';
}

// A ratio 0..1 as a whole percent, never rounding a real share to 0 or 100.
function wholePct(f) {
  if (!(f > 0)) return '0%';
  if (f >= 1) return '100%';
  const p = Math.round(f * 100);
  return (p < 1 ? '<1' : p > 99 ? '>99' : String(p)) + '%';
}

export default function Spend({ id, data, period, colorMap, srcFilter }) {
  if (!period) return null;
  const meta = data.sourceMeta;
  const scope = sourcesText(srcFilter, meta);
  return (
    <Section id={id} title="Spend" meta={`${period.label} · ${scope}`}>
      <SpendPanel data={data} period={period} colorMap={colorMap} srcFilter={srcFilter} scope={scope} />
      <SourcePanel data={data} period={period} colorMap={colorMap} />
      <EconPanel period={period} />
    </Section>
  );
}

// ---- budget references for the chart ---------------------------------------------
// Daily view: the budget's daily pace (month target ÷ days in this month, week
// target ÷ 7) — a rate, valid in any window. Cumulative view: the target itself,
// only where the running total is the budget's own spend (this calendar month
// against a monthly budget); a rolling window has no comparable total.
function budgetRefs(budget, period) {
  if (!budget || !(budget.target > 0)) return { pace: null, target: null, targetHere: false };
  const now = new Date();
  const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const pace = budget.period === 'week' ? budget.target / 7 : budget.target / dim;
  const targetHere = budget.period !== 'week' && period.key === localDateStr(now).slice(0, 7);
  return { pace, target: budget.target, targetHere };
}

// ---- c-12: spend over time ---------------------------------------------------------
function SpendPanel({ data, period, colorMap, srcFilter, scope }) {
  const phone = useMedia(BP.sm);
  const [view, setView] = useState('daily');
  const cum = view === 'cumulative';
  const meta = data.sourceMeta;
  const st = periodStats(period);
  const days = st.days;
  const range = days.length ? `${shortDate(days[0].date)} – ${shortDate(days[days.length - 1].date)}` : '';
  const legendSrcs = (period.sources || []).length ? period.sources : Object.keys(period.bySource || {});
  const budget = data.budget;
  const refs = budgetRefs(budget, period);
  const estimated = data.estimatedSources || [];
  const estSince = estSinceMap(data);
  const showEst = !cum && hasEstimatedSegments(period, estimated, estSince);

  // The strip's day: today when the window holds it, else the window's last
  // day that has happened (a past calendar month → its last day).
  const today = localDateStr();
  let dayIdx = st.todayIdx;
  if (dayIdx < 0) for (let i = days.length - 1; i >= 0; i--) if (days[i].date <= today) { dayIdx = i; break; }
  const day = dayIdx >= 0 ? days[dayIdx] : null;

  const isMonth = /^\d{4}-\d{2}$/.test(period.key || '');
  const totalLabel = isMonth && period.key === today.slice(0, 7) ? `${monthShort(period.key)} to date` : period.label;
  const budgetTone = budget ? (budget.state === 'over' ? 'crit' : budget.state === 'warn' ? 'warn' : undefined) : undefined;

  const exportItems = [
    // Exports are data: amounts stay US dollars (the columns say cost_usd).
    { header: `CSV · ${period.label} · ${scope}${displayCurrency().code !== 'USD' ? ' · amounts in USD' : ''}` },
    ...EXPORT_SETS.map(([label, set]) => ({
      label, hint: set, href: exportHref({ format: 'csv', data: set }, period.key, srcFilter), download: '',
    })),
    { separator: true },
    { label: 'Full payload', hint: 'JSON', href: exportHref({ format: 'json' }, period.key, srcFilter), download: '' },
  ];

  const desc = cum
    ? `The window’s running total${refs.targetHere ? ' against the monthly budget' : ''}${range ? ' · ' + range : ''}`
    : `Daily spend stacked by source${refs.pace ? ', with the budget’s daily pace' : ''}${range ? ' · ' + range : ''}`;

  const stats = (
    <div className="spend-hstats">
      <Stat label={totalLabel} value={money(period.cost)} title={`${period.label}: ${money(period.cost)}`} />
      {budget && budget.target > 0 ? (
        <Stat
          label="Of budget"
          value={Math.round(budget.pct) + '%'}
          tone={budgetTone}
          title={`${money(budget.spent)} of the ${money(budget.target)} budget, ${budget.label}`}
        />
      ) : null}
      <Stat
        label={st.peak ? `Peak · ${shortDate(st.peak.date)}` : 'Peak'}
        value={st.peak ? money(st.peak.total) : '—'}
      />
    </div>
  );

  return (
    <Panel span={12} className="spend-panel" title="Spend over time" desc={desc} actions={stats} bodyClassName="spend-pb">
      <div className="spend-strip">
        {day ? (
          <span className="spend-day">
            <span className="mlabel">{dayIdx === st.todayIdx ? 'Today' : 'Last day'} · {shortDate(day.date)}</span>
            <span className="fig spend-day-v">{money(day.total)}</span>
          </span>
        ) : null}
        {day ? <span className="spend-vr" aria-hidden="true" /> : null}
        <span className="spend-legend" role="list" aria-label="Legend">
          {legendSrcs.map((s) => {
            const v = day && day.bySource ? day.bySource[s] || 0 : null;
            return (
              <span role="listitem" key={s} className="spend-lg" title={day ? `${srcLabel(s, meta)} on ${shortDate(day.date)}: ${money(v)}` : undefined}>
                <Swatch color={colorMap.get(s)} />
                <span className="spend-lg-n">{srcLabel(s, meta)}</span>
                {day ? <span className="spend-lg-v">{money(v)}</span> : null}
              </span>
            );
          })}
        </span>
        <span className="spend-keys">
          {cum ? (
            <span className="spend-key"><i className="spend-k-run" aria-hidden="true" />Running total</span>
          ) : st.avg > 0 ? (
            <span className="spend-key"><i className="spend-k-avg" aria-hidden="true" />Daily average <b>{money(st.avg)}</b></span>
          ) : null}
          {!cum && refs.pace ? (
            <span className="spend-key"><i className="spend-k-ref" aria-hidden="true" />Budget pace <b>{money(refs.pace)}</b>/day</span>
          ) : null}
          {cum && refs.targetHere ? (
            <span className="spend-key"><i className="spend-k-ref" aria-hidden="true" />Budget <b>{money(refs.target)}</b></span>
          ) : null}
          {cum && refs.target && !refs.targetHere ? (
            <span className="spend-key spend-key-note">Budget line: this month’s view</span>
          ) : null}
          {showEst ? (
            <span className="spend-key"><i className="spend-k-est" aria-hidden="true" />Estimate</span>
          ) : null}
        </span>
      </div>
      <div className="spend-tools">
        <Seg
          className="mono"
          label="Chart view"
          value={view}
          onChange={setView}
          options={[
            { value: 'daily', label: 'Daily', title: 'Daily spend, stacked by source' },
            { value: 'cumulative', label: 'Cumulative', title: 'Running total over the window' },
          ]}
        />
        <Menu label="Export" icon="download" items={exportItems} title="Download this view as CSV or JSON" menuClassName="spend-menu" />
      </div>
      <SpendChart
        period={period}
        colorMap={colorMap}
        meta={meta}
        mode={view}
        avg={st.avg > 0 ? st.avg : null}
        pace={refs.pace}
        budget={refs.targetHere ? refs.target : null}
        paceLabel={refs.pace ? `Pace ${money(refs.pace)}/day` : undefined}
        budgetLabel={refs.targetHere ? `Budget ${money(refs.target)}` : undefined}
        height={phone ? 180 : 260}
        estimated={estimated}
        estSince={estSince}
      />
    </Panel>
  );
}

// ---- c-7: economics ----------------------------------------------------------------
// Coverage caveat: cache/fast are LIVE-only, so when the archive carries part
// of the headline, say how much of it the live logs cover (<1% gap = rounding).
function coverage(period) {
  const cost = period.cost || 0;
  const live = period.liveCost;
  if (typeof live !== 'number' || cost <= 0) return { full: true, live: cost, cost };
  return { full: live >= cost * 0.99, live, cost };
}

const DOTS = 40; // the fast-mode share grid: 10 × 4, one dot = 2.5%

function EconPanel({ period }) {
  const st = periodStats(period);
  const cov = coverage(period);
  const foot = !(cov.cost > 0) ? null : cov.full
    ? <>Cache and fast mode: all {money(cov.cost)} of this window is still in the live logs.</>
    : <span className="spend-cov">Cache and fast mode cover the <b>{money(cov.live)}</b> of {money(cov.cost)} still in your logs.</span>;
  return (
    <Panel span={12} className="spend-eco-p" title="Economics" ctx={period.label} flush footer={foot}>
      <div className="spend-eco">
        <CacheCol period={period} cov={cov} />
        <FastCol period={period} />
        <ThroughputCol period={period} stats={st} />
      </div>
    </Panel>
  );
}

function ColHead({ title, info, infoLabel, icon, children }) {
  return (
    <div className="spend-ec-h">
      <h4 className="spend-ec-t">
        {icon ? <Icon name={icon} size={12} className="spend-ec-ic" /> : null}
        {title}
        {info ? <InfoTip text={info} label={infoLabel} /> : null}
      </h4>
      {children}
    </div>
  );
}

function BarRow({ label, title, value, f, tone }) {
  return (
    <div className="spend-br">
      <div className="spend-br-l"><span title={title}>{label}</span><b className={tone ? 'is-' + tone : undefined}>{value}</b></div>
      <MBar value={f} max={1} color={tone === 'good' ? 'var(--good)' : tone === 'warn' ? 'var(--warn)' : tone === 'crit' ? 'var(--crit)' : 'var(--text-2)'} />
    </div>
  );
}

function CacheCol({ period, cov }) {
  const cache = period.cacheSavings;
  const has = cache && (cache.readTokens > 0 || cache.writePremium > 0);
  if (!has) {
    return (
      <div className="spend-ec">
        <ColHead title="Cache savings" info={CACHE_INFO} infoLabel="About prompt-cache savings" />
        <div className="spend-ec-big"><span className="fig spend-ec-v spend-none">—</span></div>
        <p className="hint">No prompt-cache reads or writes in this window’s live logs.</p>
      </div>
    );
  }
  const neg = cache.net < 0;
  const scale = Math.max(cache.saved || 0, cache.writePremium || 0, Math.abs(cache.net || 0)) || 1;
  // Cache reads as a share of the window's tokens — only when the live logs
  // cover the whole window (the archive keeps no token types).
  const share = cov.full && period.tokens > 0 ? Math.min(1, cache.readTokens / period.tokens) : null;
  return (
    <div className="spend-ec">
      <ColHead title="Cache savings" info={CACHE_INFO} infoLabel="About prompt-cache savings" />
      <div className="spend-ec-big">
        <span className={'fig spend-ec-v ' + (neg ? 'is-warn' : 'is-good')}>{money(cache.net)}</span>
        <span className="spend-ec-u">
          <Icon name={neg ? 'arrowup' : 'arrowdown'} size={12} className={neg ? 'spend-cost' : 'spend-good'} />
          {neg ? 'net cost' : 'net saved'}
        </span>
      </div>
      <div
        className="spend-bars"
        role="img"
        aria-label={`Prompt cache: ${money(cache.saved)} saved on ${tokens(cache.readTokens)} cached reads, less ${money(cache.writePremium)} write premium, ${money(cache.net)} net.`}
      >
        <BarRow label="Saved" title="Saved on cache reads" value={money(cache.saved)} f={(cache.saved || 0) / scale} tone="good" />
        <BarRow label="Write premium" value={cache.writePremium > 0 ? '−' + money(cache.writePremium) : money(0)} f={(cache.writePremium || 0) / scale} tone="warn" />
        <BarRow label="Net" value={money(cache.net)} f={Math.abs(cache.net || 0) / scale} tone={neg ? 'warn' : undefined} />
      </div>
      <div className="spend-ec-foot spend-ring">
        {share != null ? (
          <Arc value={share} size={34} stroke={5} tone="good" label={`${wholePct(share)} of this window’s tokens were cache reads`} />
        ) : null}
        <span className="spend-ring-t">
          {share != null ? <span className="spend-ring-l"><b className="fig">{wholePct(share)}</b> of tokens were cache reads</span> : null}
          <span className="mmeta">{tokens(cache.readTokens)} cache-read tokens</span>
        </span>
      </div>
    </div>
  );
}

function FastCol({ period }) {
  const speed = period.speedSpend;
  const has = speed && speed.fast && speed.fast.messages > 0;
  if (!has) {
    return (
      <div className="spend-ec">
        <ColHead title="Fast mode" icon="bolt" info={FAST_INFO} infoLabel="About the fast-mode premium" />
        <div className="spend-ec-big"><span className="fig spend-ec-v spend-none">—</span></div>
        <p className="hint">No fast-mode messages in this window’s live logs.</p>
      </div>
    );
  }
  const std = speed.standard || { cost: 0, messages: 0, tokens: 0 };
  const all = (speed.fast.cost || 0) + (std.cost || 0);
  const share = all > 0 ? (speed.fast.cost || 0) / all : 0;
  const lit = share > 0 ? Math.max(1, Math.min(DOTS, Math.round(share * DOTS))) : 0;
  return (
    <div className="spend-ec">
      <ColHead title="Fast mode" icon="bolt" info={FAST_INFO} infoLabel="About the fast-mode premium" />
      <div className="spend-ec-big">
        <span className="fig spend-ec-v">{wholePct(share)}</span>
        <span className="spend-ec-u">of spend ran in fast mode</span>
      </div>
      <div className="spend-dots" role="img" aria-label={`${wholePct(share)} of this window’s live spend ran in fast mode`}>
        {Array.from({ length: DOTS }, (_, i) => <i key={i} className={i < lit ? 'on' : undefined} />)}
      </div>
      <dl className="spend-kv">
        <dt title="Premium over standard">Premium</dt>
        <dd><Icon name="arrowup" size={12} className="spend-cost" />{money(speed.fastPremium)}</dd>
        <dt>Fast spend</dt><dd>{money(speed.fast.cost)}</dd>
        <dt title="Fast messages">Fast msgs</dt><dd>{num(speed.fast.messages)}</dd>
        <dt>Fast tokens</dt><dd>{tokens(speed.fast.tokens)}</dd>
        {std.messages ? <><dt title="Standard-speed spend">Standard</dt><dd>{money(std.cost)}</dd></> : null}
      </dl>
    </div>
  );
}

function ThroughputCol({ period, stats }) {
  const msgs = period.messages || 0;
  const toks = period.tokens || 0;
  return (
    <div className="spend-ec">
      <ColHead title="Throughput" />
      <div className="spend-ec-big">
        <span className="fig spend-ec-v">{num(msgs)}</span>
        <span className="spend-ec-u">messages</span>
      </div>
      <dl className="spend-kv">
        <dt>Tokens</dt><dd>{tokens(toks)}</dd>
        <dt title="Cost per message">Per message</dt><dd>{msgs > 0 ? money((period.cost || 0) / msgs) : '—'}</dd>
        <dt title="Tokens per message">Tokens / msg</dt><dd>{msgs > 0 ? tokens(toks / msgs) : '—'}</dd>
        <dt className="spend-kv-sep">Average / day <InfoTip text={PATTERN_INFO} label="About the daily pattern" size={12} /></dt>
        <dd className="spend-kv-sep">{money(stats.avg)}</dd>
        <dt>Active days</dt><dd>{num(stats.active)} <span className="spend-dim">of {num(stats.elapsed)}</span></dd>
        <dt>{stats.peak ? 'Peak · ' + shortDate(stats.peak.date) : 'Peak day'}</dt><dd>{stats.peak ? money(stats.peak.total) : '—'}</dd>
      </dl>
    </div>
  );
}

// The Anthropic API source in one line: billed vs estimated, and what was left
// out so Claude Code (already counted from this PC's logs) isn't counted twice.
// billedThrough is an EXCLUSIVE hour: "up to Dec 12, 00:00" — a date alone
// ("through Dec 12") claimed a day of which nothing was billed.
function upTo(ts) {
  const d = new Date(ts);
  return shortDate(localDateStr(d)) + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function ApiNote({ api }) {
  if (!api) return null;
  const ex = apiExcluded(api);
  const left = (ex.includeClaudeCode ? 0 : ex.cc + ex.other + ex.withheld) + ex.keys;
  return (
    <div className="hint spend-api">
      Anthropic API: billed by Anthropic{api.billedThrough ? <> up to {upTo(api.billedThrough)}</> : null}
      {api.estimatedFrom ? '; later hours are list-price estimates' : ''}.{' '}
      {ex.includeClaudeCode ? 'Claude Code usage on the organization is included (anthropicApiIncludeClaudeCode).'
        : left > 0 ? <>{money(left)} of the organization’s usage in the last 30 days is left out: Claude Code usage this PC’s logs already count, and usage that can’t be told apart from it yet.</>
          : 'Claude Code usage on the organization is left out — this PC’s logs already count it.'}{' '}
      {ex.keyCount > 0 ? null : 'Calls Cline, Roo Code, Continue or a custom source make with this organization’s keys are in their own source too (anthropicApiExcludeKeys leaves those keys out). '}
      Not part of plan value.
    </div>
  );
}

// ---- c-5: by source ---------------------------------------------------------------
// Donut: one stroke segment per source with 2 px of surface between segments.
const DONUT = { size: 184, r: 76, sw: 22 };
function Donut({ rows, total, colorMap, meta, label }) {
  const { size, r, sw } = DONUT;
  const c = size / 2;
  const segs = rows.filter((x) => x.cost > 0);
  const gap = segs.length > 1 ? (2 / r) * (180 / Math.PI) : 0; // degrees per 2 px
  const pt = (deg) => {
    const a = (deg * Math.PI) / 180;
    return [c + r * Math.sin(a), c - r * Math.cos(a)];
  };
  let at = 0;
  const paths = segs.map((x) => {
    const span = (x.cost / total) * 360;
    const a0 = at + gap / 2;
    const a1 = at + span - gap / 2;
    at += span;
    const text = `${srcLabel(x.s, meta)} ${money(x.cost)} (${sharePct(x.cost, total)})`;
    if (span >= 359.9) {
      return <circle key={x.s} cx={c} cy={c} r={r} fill="none" strokeWidth={sw} style={{ stroke: colorMap.get(x.s) }}><title>{text}</title></circle>;
    }
    if (a1 - a0 < 0.2) return null;
    const [x0, y0] = pt(a0), [x1, y1] = pt(a1);
    const d = `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
    return <path key={x.s} d={d} fill="none" strokeWidth={sw} style={{ stroke: colorMap.get(x.s) }}><title>{text}</title></path>;
  });
  return (
    <div className="spend-donut">
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
        <circle className="spend-donut-o" cx={c} cy={c} r={r + sw / 2 + 6} fill="none" />
        <circle className="spend-donut-tr" cx={c} cy={c} r={r} fill="none" strokeWidth={sw} />
        {paths}
        <circle className="spend-donut-o" cx={c} cy={c} r={r - sw / 2 - 6} fill="none" />
      </svg>
      <div className="spend-donut-c">
        <span className="mlabel">Total</span>
        <span className="fig spend-donut-v">{money(total)}</span>
        <span className="spend-donut-s">{segs.length === 1 ? '1 source' : segs.length + ' sources'}</span>
      </div>
    </div>
  );
}

function SourcePanel({ data, period, colorMap }) {
  const narrowShell = useMedia(BP.md); // <1024: no controls bar, the filter lives in the mobile header
  const meta = data.sourceMeta;
  const by = period.bySource || {};
  const rows = Object.keys(by)
    .map((s) => ({ s, ...by[s] }))
    .sort((a, b) => (b.cost || 0) - (a.cost || 0) || (b.tokens || 0) - (a.tokens || 0));
  const total = period.cost || 0;
  const totals = data.totals || {};
  const allBy = totals.bySource || {};
  const allOrder = (data.allSources || Object.keys(allBy)).filter((s) => allBy[s] && allBy[s].cost > 0);
  const filterHint = narrowShell ? 'Filter sources with the Sources button.' : 'Filter sources with the source chips above.';

  const allTime = (
    <div className="spend-alltime">
      <div className="spend-at-h">
        <span className="mlabel">All time</span>
        <span className="spend-at-v">{money(totals.cost)} <span className="spend-dim">· {num(totals.messages)} msgs</span></span>
      </div>
      {allOrder.length > 1 ? (
        <div className="share spend-share-thin" role="img" aria-label="All-time share of spend by source">
          {allOrder.map((s) => (
            <i key={s} style={{ flex: `${allBy[s].cost} 1 0`, background: colorMap.get(s) }} title={`${srcLabel(s, meta)} ${money(allBy[s].cost)}`} />
          ))}
        </div>
      ) : null}
      <div className="hint spend-alltime-h">Colors identify a source everywhere on the page. {filterHint}</div>
    </div>
  );

  if (period.singleSource) {
    const s = (period.sources && period.sources[0]) || rows[0]?.s || '';
    return (
      <Panel span={12} className="spend-src" title="By source" ctx={period.label} bodyClassName="fcol spend-src-body">
        <div className="spend-src-main">
          <div className="hint spend-single">
            Single source: <b>{srcLabel(s, meta)}</b>{estimatedIn(s, data, period) ? <> <Est title={s === API_SOURCE ? API_EST_TITLE : undefined} /></> : null} accounts for 100% of this view.
          </div>
          <Sparkline period={period} color={s ? colorMap.get(s) : undefined} />
        </div>
        {allTime}
      </Panel>
    );
  }

  const spent = rows.filter((x) => x.cost > 0);
  const donutLabel = `Spend by source, ${period.label}: ` + (spent.length
    ? spent.map((x) => `${srcLabel(x.s, meta)} ${money(x.cost)} (${sharePct(x.cost, total)})`).join(', ')
    : 'no spend');

  return (
    <Panel span={12} className="spend-src" title="By source" ctx={period.label} bodyClassName="fcol spend-src-body">
      <div className="spend-src-main">
        {spent.length && total > 0 ? (
          <Donut rows={rows} total={total} colorMap={colorMap} meta={meta} label={donutLabel} />
        ) : null}
        {rows.length ? (
          <div className="tbl spend-tbl" role="table" aria-label={`Spend by source, ${period.label}`}>
            <div className="tr th" role="row">
              <span role="columnheader">Source</span>
              <span role="columnheader" className="r">Spend</span>
              <span role="columnheader" className="r">Share</span>
              <span role="columnheader" className="r c-tok">Tokens</span>
            </div>
            {rows.map((r) => {
              const label = srcLabel(r.s, meta);
              return (
                <div className="tr" role="row" key={r.s}>
                  <span role="cell" className="cell-name">
                    <Swatch color={colorMap.get(r.s)} className="spend-sw" />
                    <span className="two">
                      <span className="t-row">
                        <span className="t">{label}</span>
                        {estimatedIn(r.s, data, period) ? <Est title={r.s === API_SOURCE ? API_EST_TITLE : undefined} /> : null}
                      </span>
                      {label !== r.s ? <span className="sub">{r.s}</span> : null}
                    </span>
                  </span>
                  <span role="cell" className="r spend-num">{money(r.cost)}</span>
                  <span role="cell" className="r spend-num muted">{sharePct(r.cost, total)}</span>
                  <span role="cell" className="r spend-num muted c-tok">{tokens(r.tokens)}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="hint">No source recorded any spend in this window.</div>
        )}
        {by[API_SOURCE] ? <ApiNote api={data.anthropicApi} /> : null}
      </div>
      {allTime}
    </Panel>
  );
}
