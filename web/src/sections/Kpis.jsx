// =============================================================================
// sections/Kpis.jsx — the KPI row ("Overview"): hero period spend + 4 tiles.
// OWNER: the Kpis section engineer. Styles: ./Kpis.css, scoped .sec-kpis.
//
// PROPS (SectionProps — built in App.jsx):
//   id          'kpis' — render on the root <Section id={id}> (no title, so no
//               group number; the rail's "Overview" item points here)
//   data        payload; reads today{cost,tokens,messages}, week{…} (fallback for
//               last7 from an older server), periods[] (last30 = the Today tile's
//               baseline + its 14-day bars, last7/last14 = the week tile and its
//               prior-week line, every period's daily[] = the All time "Since"),
//               totals{cost,tokens,messages,sessions}, sourceFilter
//   period      selected period: cost, tokens, messages, sessions, daily[]{date,total},
//               prev{cost,tokens,messages}, label, key  (may be undefined)
//   (colorMap, srcFilter, thresholds, notify, gfx, theme, onStopped, onPeriod,
//    viewOnly, phone, error: unused — nothing here POSTs)
//
// LAYOUT (Observatory row 1): main ≥ 1017 px → hero 1.6fr + 4 × 1fr; narrower
// main → the hero takes its own row over 4 tiles; ≤ 760 → hero + 2 × 2.
// The 5-hour block and burn-rate tiles live in Live (sections/Live.jsx) now.
// Nothing here ticks: every figure changes only with a new payload.
// =============================================================================
import { useId } from 'react';
import { Section, InfoTip, Delta, cx } from '../ui.jsx';
import { money, tokens, num, pctChange, shortDate, longDate, localDateStr, MONTHS } from '../lib.js';
import './Kpis.css';

const HERO_INFO = 'API list-price estimate across every selected source. On a Pro, Max or Ultra plan this expresses relative usage, not a bill.';

// "the previous 30 days" / "Aug 2026" — what period.prev covers.
function prevLabel(period) {
  const m = /^last(\d+)$/.exec(period.key || '');
  if (m) return `the previous ${m[1]} days`;
  const k = /^(\d{4})-(\d{2})$/.exec(period.key || '');
  if (k) {
    const d = new Date(Number(k[1]), Number(k[2]) - 2, 1);
    return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }
  return 'the previous window';
}

// "30 days" for a rolling period, else its own label ("Dec 2026") — keeps the
// Tokens tile's caps label short enough for the narrow 1440 px tile.
function shortPeriod(period) {
  const m = /^last(\d+)$/.exec(period.key || '');
  return m ? `${m[1]} days` : period.label;
}

// Days of the period that have happened (a calendar month carries its future days).
function pastDays(period) {
  const today = localDateStr();
  const days = (period && period.daily) || [];
  const past = days.filter((d) => d.date <= today);
  return past.length ? past : days;
}

// Earliest day with spend in any period the payload carries (rolling ≤ 180 days
// + ≤ 24 calendar months). `whole` = those months account for the all-time cost,
// i.e. nothing older sits only in the archive totals.
function firstSpend(data) {
  let first = null;
  for (const p of data.periods || []) {
    for (const d of p.daily || []) {
      if ((d.total || 0) > 0 && (first == null || d.date < first)) first = d.date;
    }
  }
  const months = (data.periods || []).filter((p) => /^\d{4}-\d{2}$/.test(p.key || ''));
  const covered = months.reduce((s, p) => s + (p.cost || 0), 0);
  const total = (data.totals && data.totals.cost) || 0;
  return { first, whole: covered >= total - Math.max(0.01, total * 0.001) };
}
const monthYear = (ds) => {
  const p = String(ds).split('-').map(Number);
  return `${MONTHS[p[1] - 1] || '?'} ${p[0]}`;
};

// A value's character count drives its size (a container-query clamp in
// Kpis.css), so a five-figure total steps down instead of running out of the tile.
const fitStyle = (text) => ({ '--n': Math.max(4, String(text).length) });

export default function Kpis({ id, data, period }) {
  const periods = data.periods || [];
  const last30 = periods.find((p) => p.key === 'last30');
  const last14 = periods.find((p) => p.key === 'last14');
  const last7 = periods.find((p) => p.key === 'last7');
  // the Today tile compares against the 30-day average, whatever period is selected
  const base = last30 ? pastDays(last30) : [];
  const avg30 = last30 && base.length ? (last30.cost || 0) / base.length : null;
  // its bars: the last 14 days that have happened, today last
  const bars = (last14 ? pastDays(last14) : base).slice(-14);
  return (
    <Section id={id}>
      <div className="kpis" role="group" aria-label="Key figures">
        {period ? <HeroTile period={period} /> : null}
        <DayTile today={data.today} avg={avg30} days={bars} />
        <WeekTile week={last7 || data.week} isPeriod={!!last7} prior={last14 ? pastDays(last14).slice(0, -7) : null} />
        <AllTimeTile data={data} />
        {period ? <TokensTile period={period} /> : null}
      </div>
    </Section>
  );
}

function Label({ children, aside, info, infoLabel }) {
  return (
    <div className="kt-l">
      <span className="kt-lt">{children}</span>
      {info ? <InfoTip text={info} label={infoLabel} /> : null}
      {aside ? <span className="kt-la">{aside}</span> : null}
    </div>
  );
}

function HeroTile({ period }) {
  const days = pastDays(period);
  const today = localDateStr();
  const values = days.map((d) => d.total || 0);
  const last = days[days.length - 1];
  const cap = days.length > 1 ? [shortDate(days[0].date), last.date === today ? 'Today' : shortDate(last.date)] : null;
  const prev = period.prev || {};
  const dCost = pctChange(period.cost, prev.cost);
  const value = money(period.cost);
  const perDay = days.length ? (period.cost || 0) / days.length : null;
  return (
    <div className="kt kt-hero accent-edge">
      <Label
        info={HERO_INFO}
        infoLabel={`About Spend · ${period.label}`}
        aside={perDay != null
          ? <span title={`Average per day over the ${days.length} day${days.length === 1 ? '' : 's'} so far`}>{money(perDay)} / day</span>
          : null}
      >
        <span className="sr">Spend · </span>{period.label}
      </Label>
      <div className="kt-v kt-v-hero" style={fitStyle(value)}>{value}</div>
      <div className="kt-d">
        {dCost != null ? (
          <><Delta pct={dCost} title="Change in spend vs the previous equal-length window" /><span>vs <b>{money(prev.cost)}</b> in {prevLabel(period)}</span></>
        ) : (
          <span>No spend recorded in {prevLabel(period)} to compare with</span>
        )}
      </div>
      <AreaSpark values={values} label={`Daily spend, ${period.label}`} cap={cap} />
    </div>
  );
}

function DayTile({ today, avg, days }) {
  const t = today || { cost: 0, tokens: 0, messages: 0 };
  const d = avg > 0 ? pctChange(t.cost, avg) : null;
  const value = money(t.cost);
  return (
    <div className="kt">
      <Label>Today</Label>
      <div className="kt-v" style={fitStyle(value)}>{value}</div>
      <div className="kt-d">
        {d != null
          ? <span className="kt-dd" title={`30-day daily average ${money(avg)}`}><Delta pct={d} digits={0} /><span>vs 30-day avg</span></span>
          : <span>since midnight</span>}
      </div>
      <div className="kt-m">
        <span><b>{tokens(t.tokens)}</b> tokens</span>
        <span><b>{num(t.messages)}</b> msgs</span>
      </div>
      <MiniBars days={days} />
    </div>
  );
}

// The Last 7 days PERIOD (today + the 6 days before it), so this tile and the
// period of the same name never disagree; an older server's rolling week
// otherwise (no comparison, no line).
function WeekTile({ week, isPeriod, prior }) {
  const w = week || { cost: 0, tokens: 0, messages: 0 };
  const prev = (isPeriod && w.prev) || {};
  const d = pctChange(w.cost, prev.cost);
  const value = money(w.cost);
  const days = isPeriod ? pastDays(w) : [];
  return (
    <div className="kt">
      <Label>Last 7 days</Label>
      <div className="kt-v" style={fitStyle(value)}>{value}</div>
      <div className="kt-d">
        {d != null
          ? <span className="kt-dd" title={`The 7 days before: ${money(prev.cost)}`}><Delta pct={d} /><span>vs prior 7 days</span></span>
          : null}
      </div>
      <div className="kt-m">
        <span title="Average per day"><b>{money((w.cost || 0) / 7)}</b> / day</span>
        <span><b>{tokens(w.tokens)}</b> tokens</span>
        <span><b>{num(w.messages)}</b> msgs</span>
      </div>
      <MiniLine values={days.map((x) => x.total || 0)} prior={prior && prior.length === 7 ? prior.map((x) => x.total || 0) : null} />
    </div>
  );
}

function AllTimeTile({ data }) {
  const t = data.totals || {};
  const value = money(t.cost);
  const { first, whole } = firstSpend(data);
  const filtered = !!(data.sourceFilter && data.sourceFilter.length);
  return (
    <div className="kt">
      <Label aside={filtered ? <span title="Only the sources selected above">Selected</span> : null}>All time</Label>
      <div className="kt-v" style={fitStyle(value)}>{value}</div>
      <div className="kt-m">
        <span><b>{num(t.sessions)}</b> sessions</span>
        <span><b>{num(t.messages)}</b> msgs</span>
      </div>
      <div className="kt-f">
        {first ? (
          <span title={whole ? `First recorded spend: ${longDate(first)}` : `Earliest spend shown: ${longDate(first)} — the totals also count older archived days`}>
            <span className="kt-fl">{whole ? 'Since' : 'Since before'}</span> <b>{monthYear(first)}</b>
          </span>
        ) : (
          <span className="kt-fl">No spend recorded yet</span>
        )}
      </div>
    </div>
  );
}

function TokensTile({ period }) {
  const prev = period.prev || {};
  const dTok = pctChange(period.tokens, prev.tokens);
  const value = tokens(period.tokens);
  return (
    <div className="kt">
      <Label>Tokens · {shortPeriod(period)}</Label>
      <div className="kt-v" style={fitStyle(value)}>{value}</div>
      <div className="kt-d">
        {dTok != null ? (
          <span className="kt-tc" title={`Change in tokens vs ${prevLabel(period)}`}>
            {dTok > 0 ? '+' : dTok < 0 ? '−' : '±'}{Math.abs(dTok).toFixed(0)}% vs previous
          </span>
        ) : null}
      </div>
      <div className="kt-f">
        <span><b>{num(period.messages)}</b> <span className="kt-fl">msgs</span></span>
        <span><b>{num(period.sessions)}</b> <span className="kt-fl">sessions</span></span>
      </div>
    </div>
  );
}

// ---- mini charts (decorative summaries of numbers shown elsewhere; each has an
//      img role + a label so a screen reader still hears what it is) ----------------

// Hero: accent line + a soft accent wash fading down.
function AreaSpark({ values, label, cap }) {
  const gid = useId().replace(/:/g, '');
  const vals = (values || []).map((v) => (isFinite(v) ? Math.max(0, Number(v)) : 0));
  if (vals.length < 2) return <div className="kt-spark" aria-hidden="true" />;
  const W = 300, H = 48;
  const max = Math.max(...vals) * 1.08 || 1;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * W, H - 2 - (v / max) * (H - 4)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return (
    <div className="kt-spark">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: 'var(--accent)', stopOpacity: 0.32 }} />
            <stop offset="1" style={{ stopColor: 'var(--accent)', stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        <path d={`${line} L${W} ${H} L0 ${H} Z`} fill={`url(#${gid})`} />
        <path d={line} className="kt-line" vectorEffect="non-scaling-stroke" />
      </svg>
      {cap ? <div className="kt-cap"><span>{cap[0]}</span><span>{cap[1]}</span></div> : null}
    </div>
  );
}

// Today: the last 14 days as bars, today's in the accent.
function MiniBars({ days }) {
  if (!days || days.length < 2) return null;
  const today = localDateStr();
  const W = 140, H = 30, n = days.length, slot = W / n, bw = Math.max(2, slot * 0.6);
  const max = Math.max(...days.map((d) => d.total || 0)) || 1;
  return (
    <svg className="kt-mini" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Daily spend, last ${n} days`}>
      {days.map((d, i) => {
        const h = Math.max(1, ((d.total || 0) / max) * (H - 2));
        return <rect key={d.date} className={d.date === today ? 'on' : undefined} x={(i * slot + (slot - bw) / 2).toFixed(2)} y={(H - h).toFixed(2)} width={bw.toFixed(2)} height={h.toFixed(2)} />;
      })}
    </svg>
  );
}

// Last 7 days: this week's line, the week before dashed on the same scale.
function MiniLine({ values, prior }) {
  if (!values || values.length < 2) return null;
  const W = 120, H = 30;
  const all = prior ? values.concat(prior) : values;
  const max = Math.max(...all) * 1.08 || 1;
  const path = (vs) => vs.map((v, i) => (i ? 'L' : 'M') + ((i / (vs.length - 1)) * W).toFixed(1) + ' ' + (H - 2 - (Math.max(0, v) / max) * (H - 4)).toFixed(1)).join(' ');
  return (
    <svg className="kt-mini" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
      aria-label={prior ? 'Daily spend, last 7 days, with the 7 days before as a dashed line' : 'Daily spend, last 7 days'}>
      {prior ? <path d={path(prior)} className={cx('kt-line', 'prior')} vectorEffect="non-scaling-stroke" /> : null}
      <path d={path(values)} className="kt-line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
