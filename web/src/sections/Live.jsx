// =============================================================================
// sections/Live.jsx — the Live panel (STUB left by the foundation; the Live
// section engineer replaces this file and adds ./Live.css, scoped .sec-live).
//
// PROPS: SectionProps (see App.jsx — data, period, colorMap, srcFilter,
// thresholds, notify, gfx, theme, onStopped, onPeriod, viewOnly, phone, error)
//   + inline  false: App mounts it in <aside class="insp" aria-label="Live">,
//               the sticky third column at ≥1280 px (a single column of cards);
//             true:  App mounts it inside .content right after <Kpis> below
//               1280 px (cards in an auto-fill grid).
// Only one instance renders at a time. Root: <div id={id} className={cx('sec-live', inline && 'inline')}>.
// =============================================================================
import { cx } from '../ui.jsx';
import { liveStatus } from '../lib.js';

export default function Live({ id, data, error, inline }) {
  const s = liveStatus(data, error);
  return (
    <div id={id} className={cx('sec-live', inline && 'inline')} style={inline ? undefined : { padding: 16 }}>
      <div className="panel">
        <div className="ph"><h2 className="pt">Live</h2><span className="ctx">{s.word}</span></div>
        <div className="pb hint">{s.head}{s.parts.length ? ' · ' + s.parts.join(' · ') : ''}</div>
      </div>
    </div>
  );
}
