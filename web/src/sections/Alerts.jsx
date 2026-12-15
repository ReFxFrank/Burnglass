// =============================================================================
// sections/Alerts.jsx — limit + spend-anomaly alert cards, shown inside the
// Live panel (sections/Live.jsx). OWNER: the Live section engineer.
// Styles: ./Alerts.css, scoped .sec-live .lv-alert (the "+N more" tooltip
// body is portalled to <body> and uses its own .alerts-more-list class).
//
//   <AlertCards alerts notify thresholds />
//     alerts      payload.alerts[] = { key, label, pct, threshold, resetsAt,
//                 provider, kind?: 'anomaly', detail?, ratio?, todayCost?, baseline? }
//                 (server order: most-urgent-first, a spend anomaly first)
//     notify      { permission, request() } → "Enable desktop alerts" while
//                 permission === 'default' (on the first card)
//     thresholds  number[] (ascending) — a limit alert past the TOP threshold
//                 is red, like the meter it came from
//
// Renders nothing when there are no alerts. Desktop notifications are fired by
// App (lib.fireAlertNotifications, dedup key 'pulse-alerted') — this only
// displays. Up to MAX_CARDS cards; the rest sit behind a "+N more" tooltip.
// The rail's Limits badge counts the same alerts.
// =============================================================================
import { Btn, Tip, cx } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { dur, formatReset, money, useTick } from '../lib.js';
import './Alerts.css';

const HOUR = 3600e3;
const MAX_CARDS = 3;
const isAnomaly = (a) => a && a.kind === 'anomaly';
const num = (v) => typeof v === 'number' && isFinite(v);

// "resets in 2d 18h (Mon 01:54)" — ticks every 30 s, every second in the last hour.
function ResetIn({ ts }) {
  const left = ts - Date.now();
  useTick(left > 0 && left < HOUR ? 1000 : 30000);
  if (!num(ts)) return null;
  if (left <= 0) return <> · resetting now</>;
  return <> · resets in {dur(left)} ({formatReset(ts)})</>;
}

// Anomaly sentence: built from the numeric fields when the server sends them
// (money() formatting), else its preformatted `detail`.
function AnomalyText({ a }) {
  if (num(a.todayCost) && num(a.ratio) && num(a.baseline)) {
    return (
      <>Today <b className="tn">{money(a.todayCost)}</b> is <b className="tn">{a.ratio.toFixed(1)}×</b> your recent daily average{' '}
        <span className="muted">({money(a.baseline)})</span></>
    );
  }
  const d = String(a.detail || a.label || '');
  return <>{d.charAt(0).toUpperCase() + d.slice(1)}</>;
}

function LimitText({ a }) {
  return (
    <>
      {a.label} is at <b className="tn">{Math.round(a.pct)}%</b>{' '}
      <span className="muted">— past your {a.threshold}% alert{num(a.resetsAt) ? <ResetIn ts={a.resetsAt} /> : null}</span>
    </>
  );
}

function moreLine(a) {
  if (isAnomaly(a)) return a.detail || a.label;
  return `${a.label} · ${Math.round(a.pct)}% (past ${a.threshold}%)`;
}

function AlertCard({ a, crit, notify, more }) {
  const anomaly = isAnomaly(a);
  return (
    <div className={cx('lv-alert', crit && 'crit')} role="status">
      <Icon name="alert" size={18} className="la-ic" />
      <div className="la-b">
        <span className="la-t">{anomaly ? 'Unusual spend' : 'Approaching a limit'}</span>
        <p className="la-p">{anomaly ? <AnomalyText a={a} /> : <LimitText a={a} />}</p>
        <div className="la-act">
          {anomaly
            ? <a className="la-link" href="#spend">View spend</a>
            : <a className="la-link" href="#live-limits">View limits</a>}
          {more}
          {notify ? <Btn size="sm" onClick={notify.request}>Enable desktop alerts</Btn> : null}
        </div>
      </div>
    </div>
  );
}

export function AlertCards({ alerts, notify, thresholds }) {
  const list = (alerts || []).filter(Boolean);
  if (!list.length) return null;
  const top = thresholds && thresholds.length > 1 ? thresholds[thresholds.length - 1] : null;
  const isCrit = (a) => top != null && !isAnomaly(a) && (a.threshold >= top || a.pct >= top);
  const shown = list.slice(0, MAX_CARDS);
  const rest = list.slice(MAX_CARDS);
  const canNotify = notify && notify.permission === 'default' ? notify : null;
  const more = rest.length ? (
    <Tip
      content={<ul className="alerts-more-list">{rest.map((a) => <li key={a.key}>{moreLine(a)}</li>)}</ul>}
      side="bottom"
    >
      <button type="button" className="la-more" aria-label={`${rest.length} more alert${rest.length === 1 ? '' : 's'}: ${rest.map(moreLine).join('; ')}`}>
        +{rest.length} more
      </button>
    </Tip>
  ) : null;
  return (
    <>
      {shown.map((a, i) => (
        <AlertCard
          key={a.key || i}
          a={a}
          crit={isCrit(a)}
          notify={i === 0 ? canNotify : null}
          more={i === shown.length - 1 ? more : null}
        />
      ))}
    </>
  );
}

export default AlertCards;
