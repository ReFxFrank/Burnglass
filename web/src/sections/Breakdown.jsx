// =============================================================================
// sections/Breakdown.jsx — "Breakdown": models, effort, projects, accounts.
// OWNER: the Breakdown section engineer. Styles: ./Breakdown.css, scoped .sec-breakdown.
//
// PROPS (SectionProps — built in App.jsx):
//   id          'breakdown' — root <Section id={id} title="Breakdown" meta="Models · effort · projects">
//   data        payload; reads modesLogged (tooltip wording), activeNow (the LIVE
//               chip on the effort level in use now), accounts (By account)
//   period      byModel{model:{cost,tokens,messages,speeds{fast?,standard?},tiers,
//               efforts{level:msgs},ultracode}}, effortSpend{level:{cost,tokens,messages}}
//               (levels low…max, ultracode, default), byProject[]{project,cost,tokens,
//               messages,sessions} (top 30 + "(other)"/"(unknown)"), byAccount, cost,
//               label, liveCost (may be undefined → render nothing)
//   (colorMap, srcFilter, thresholds, notify, gfx, theme, onStopped, onPeriod: unused)
//
// LAYOUT (Observatory): Models c-7 (bleed table + total row) beside a c-5 column
// holding Effort over Top projects; By account c-12 underneath. When the main
// column is ≤ 1016 px the two halves stack and Effort + Top projects sit side by
// side (≥ 700 px) or stack. The model table itself follows its own width
// (container `bdm`): ≥ 700 shows the raw model id beside the provider chip,
// < 520 turns every row into a 3-line card.
//
// DATA NOTES
// - byModel cost/tokens/messages merge live logs AND the archive; speeds,
//   efforts and ultracode are LIVE-only. The effort mix therefore uses the live
//   message count (Σ speeds) as its denominator, so archived messages never
//   masquerade as "Default".
// - effortSpend and byProject are LIVE-only: shares are of their own totals,
//   and a coverage note appears when the live logs hold < 99% of period.cost.
// - The fast-mode premium lives in the Spend section's economics panel; here a
//   model row only carries its fast-message count (chip beside the name).
// - "By source" is the Spend section's panel.
// =============================================================================
import { Section, Panel, MBar, FastChip, Tip, Empty, useClamp, cx } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { modelFamily, FAMILY_META } from '../model-families.js';
import {
  money, tokens, num, prettyModel, projectBase, effortLabel,
  EFFORT_LEVELS, EFFORT_RAMP, useMedia, BP,
} from '../lib.js';
import { AccountSplit, multiAccount } from '../accounts.jsx';
import './Breakdown.css';

// Effort buckets in display order. Unknown recorded levels (a future level the
// UI has no name for) slot in before ultracode so they are never dropped.
const EFFORT_ORDER = [...EFFORT_LEVELS, 'ultracode', 'default'];
const HIGH_OR_ABOVE = new Set(['high', 'xhigh', 'max', 'ultra', 'ultracode']);
const effortColor = (k) => EFFORT_RAMP[k] || EFFORT_RAMP.default;

// Share of a total as text: 39.7% · 0.31% (two decimals under 1%) · 0%.
function shareText(v, total) {
  if (!(total > 0) || !(v > 0)) return '0%';
  const f = (v / total) * 100;
  return f.toFixed(f < 1 ? 2 : 1) + '%';
}
const sum = (arr, f) => arr.reduce((a, x) => a + (f ? f(x) : x), 0);

// "covers $X of this period's $Y" — for LIVE-only breakdowns on long windows.
function coverage(period) {
  const cost = period.cost || 0;
  const live = period.liveCost;
  if (typeof live !== 'number' || cost <= 0 || live >= cost * 0.99) return null;
  return (
    <div className="hint bd-cov">
      Covers <b>{money(live)}</b> of this period’s {money(cost)} still in your logs. Archived days keep
      day and model totals only.
    </div>
  );
}

// Ordered effort parts for one model row: recorded levels, ultracode (hatched),
// and the live messages with no recorded level ("Default").
function mixParts(r) {
  const eff = r.efforts || {};
  const parts = [];
  for (const k of EFFORT_LEVELS) if (eff[k] > 0) parts.push({ key: k, n: eff[k] });
  for (const k of Object.keys(eff)) {
    if (!EFFORT_LEVELS.includes(k) && eff[k] > 0) parts.push({ key: k, n: eff[k] });
  }
  if (r.ultracode > 0) parts.push({ key: 'ultracode', n: r.ultracode });
  const live = sum(Object.values(r.speeds || {}));
  const rec = sum(parts, (p) => p.n);
  if (live - rec > 0) parts.push({ key: 'default', n: live - rec });
  return parts;
}

// Tooltip body shared by the model effort-mix bars and the by-effort share bar.
function MixTip({ title, parts }) {
  const total = sum(parts, (p) => p.n);
  return (
    <div className="bd-tip">
      {title ? <div className="bd-tip-h">{title}</div> : null}
      {parts.map((p) => (
        <div className="bd-tip-r" key={p.key}>
          <i className={cx('bd-tip-k', p.key === 'ultracode' && 'hatch')} style={{ backgroundColor: effortColor(p.key) }} />
          <span className="bd-tip-l">{effortLabel(p.key)}</span>
          <span className="bd-tip-n">{num(p.n)} msgs</span>
          <span className="bd-tip-p">{shareText(p.n, total)}</span>
        </div>
      ))}
    </div>
  );
}
const mixAria = (lead, parts) => {
  const total = sum(parts, (p) => p.n);
  return lead + ': ' + parts.map((p) => `${effortLabel(p.key)} ${shareText(p.n, total)}`).join(', ');
};

// Stacked 100% bar of effort parts. Focusable so keyboard users reach the tip.
function MixBar({ parts, title, className }) {
  if (!parts.length) return <span className="muted bd-none-mix" title="No per-message detail (archived days only)">—</span>;
  return (
    <Tip content={<MixTip title={title} parts={parts} />}>
      <span className={cx('mix', className)} tabIndex={0} role="img" aria-label={mixAria(title || 'Effort mix', parts)}>
        {parts.map((p) => (
          <i
            key={p.key}
            className={p.key === 'ultracode' ? 'hatch' : undefined}
            style={{ flex: `${p.n} 1 0`, backgroundColor: effortColor(p.key) }}
          />
        ))}
      </span>
    </Tip>
  );
}

// Fast-mode messages of a model: the shared chip + a screen-reader word.
function FastCount({ n }) {
  return (
    <span className="bd-fast">
      <FastChip count={n} />
      <span className="bd-sr"> fast-mode messages</span>
    </span>
  );
}

// Provider chip: family-colour dot + provider word (mono 11 px).
function ProviderChip({ model }) {
  const fam = modelFamily(model);
  const meta = FAMILY_META[fam] || FAMILY_META.other;
  return (
    <span className="bd-prov">
      <i aria-hidden="true" style={{ backgroundColor: meta.css }} />
      {meta.label}
    </span>
  );
}

// ---- Models -------------------------------------------------------------------
function ModelTable({ period }) {
  const phone = useMedia(BP.sm);
  const byModel = period.byModel || {};
  const rows = Object.keys(byModel)
    .map((m) => ({ model: m, ...byModel[m] }))
    .sort((a, b) => b.cost - a.cost || b.messages - a.messages);
  const total = sum(rows, (r) => r.cost) || period.cost || 0;
  const [shown, toggle] = useClamp(rows, phone ? 5 : 8, 'models');
  const hasMinimal = rows.some((r) => r.efforts && r.efforts.minimal > 0);
  // Codex's "ultra" earns a legend entry only where a row recorded it (like
  // minimal), so a Claude-only dashboard keeps the familiar legend.
  const hasUltra = rows.some((r) => r.efforts && r.efforts.ultra > 0);
  // the legend only earns its place when some row carries a recorded level
  const anyEffort = rows.some((r) => r.ultracode > 0 || Object.values(r.efforts || {}).some((n) => n > 0));

  if (!rows.length) return <Empty title="No model usage in this window" />;
  const totTok = sum(rows, (r) => r.tokens || 0);
  const totMsg = sum(rows, (r) => r.messages || 0);
  const totFast = sum(rows, (r) => (r.speeds && r.speeds.fast) || 0);
  return (
    <>
      <div className="bd-mq">
        <div className="tbl bleed tbl-model" role="table" aria-label="Spend by model">
          <div className="tr th" role="row">
            <span role="columnheader">Model</span>
            <span role="columnheader" className="r">Cost</span>
            <span role="columnheader">Share</span>
            <span role="columnheader" className="r c-tok">Tokens</span>
            <span role="columnheader" className="r c-msg">Msgs</span>
            <span role="columnheader" className="c-mix">Effort mix</span>
          </div>
          {shown.map((r) => {
            const name = prettyModel(r.model) || r.model;
            const parts = mixParts(r);
            const fast = (r.speeds && r.speeds.fast) || 0;
            return (
              <div className="tr" role="row" key={r.model}>
                <span className="c-n" role="cell" title={r.model}>
                  <span className="bd-name">
                    <span className="t">{name}</span>
                    {fast > 0 ? <FastCount n={fast} /> : null}
                  </span>
                  <span className="bd-sub">
                    <ProviderChip model={r.model} />
                    {name !== r.model ? <span className="bd-id">{r.model}</span> : null}
                  </span>
                </span>
                <span className="r c-cost" role="cell">{money(r.cost)}</span>
                <span className="c-share" role="cell">
                  <MBar value={r.cost} max={total} />
                  <span className="bd-pct">{shareText(r.cost, total)}</span>
                </span>
                <span className="r c-tok" role="cell">{tokens(r.tokens)}<span className="u"> tok</span></span>
                <span className="r c-msg" role="cell">{num(r.messages)}<span className="u"> msgs</span></span>
                <span className="c-mix" role="cell"><MixBar parts={parts} title={name + ' · effort mix'} /></span>
              </div>
            );
          })}
          <div className="tr bd-tot" role="row">
            <span className="c-n" role="rowheader">
              <span className="bd-name"><span className="tot">Total</span>{totFast > 0 ? <FastCount n={totFast} /> : null}</span>
            </span>
            <span className="r c-cost" role="cell">{money(total)}</span>
            <span className="c-share" role="cell"><span className="bd-pct l">{total > 0 ? '100%' : '0%'}</span></span>
            <span className="r c-tok" role="cell">{tokens(totTok)}<span className="u"> tok</span></span>
            <span className="r c-msg" role="cell">{num(totMsg)}<span className="u"> msgs</span></span>
            <span className="c-mix" role="cell" />
          </div>
        </div>
      </div>
      {toggle}
      {anyEffort ? <div className="eff-key" aria-hidden="true">
        {EFFORT_LEVELS.filter((k) => (k !== 'minimal' || hasMinimal) && (k !== 'ultra' || hasUltra)).map((k) => (
          <span key={k}><i style={{ backgroundColor: effortColor(k) }} />{effortLabel(k)}</span>
        ))}
        <span><i className="hatch" style={{ backgroundColor: effortColor('ultracode') }} />Ultracode</span>
        <span><i style={{ backgroundColor: effortColor('default') }} />Default</span>
      </div> : null}
    </>
  );
}

// ---- Effort -------------------------------------------------------------------
function EffortPanelBody({ period, liveKey }) {
  const spend = period.effortSpend || {};
  const keys = [
    ...EFFORT_ORDER.filter((k) => k !== 'ultracode' && k !== 'default'),
    ...Object.keys(spend).filter((k) => !EFFORT_ORDER.includes(k)),
    'ultracode', 'default',
  ].filter((k) => spend[k] && (spend[k].messages > 0 || spend[k].cost > 0));
  if (!keys.some((k) => k !== 'default')) {
    return (
      <div className="hint bd-none">
        No effort recorded in this window — set a level with <code>/effort</code> and it appears here.
      </div>
    );
  }
  // Highest level first, like the ramp reads top-down; Default stays last.
  const rowsKeys = [...keys.filter((k) => k !== 'default').reverse(), ...keys.filter((k) => k === 'default')];
  const msgs = sum(keys, (k) => spend[k].messages || 0);
  const costTot = sum(keys, (k) => spend[k].cost || 0);
  const max = Math.max(...keys.map((k) => spend[k].cost || 0));
  const hi = sum(keys.filter((k) => HIGH_OR_ABOVE.has(k)), (k) => spend[k].cost || 0);
  const parts = keys.filter((k) => spend[k].messages > 0).map((k) => ({ key: k, n: spend[k].messages }));
  return (
    <>
      <div className="bd-eff" role="table" aria-label="Spend by effort level">
        <div className="bd-er th" role="row">
          <span role="columnheader" className="bd-el">Level</span>
          <span role="columnheader"><span className="bd-sr">Share of spend bar</span></span>
          <span role="columnheader" className="r">Spend</span>
          <span role="columnheader" className="r">Share</span>
          <span role="columnheader" className="r bd-em">Msgs</span>
        </div>
        {rowsKeys.map((k) => {
          const r = spend[k];
          const live = liveKey && liveKey === k;
          return (
            <div className={cx('bd-er', live && 'is-live')} role="row" key={k} title={`${effortLabel(k)}: ${num(r.messages)} msgs · ${tokens(r.tokens)} tokens`}>
              <span className="bd-el" role="cell">
                <i className={cx('bd-ring', k === 'default' && 'def')} aria-hidden="true" style={{ borderColor: effortColor(k) }} />
                <span className="bd-lab">
                  <span className={cx('bd-elt', (k === 'ultracode' || k === 'ultra') && 'ultra')}>{effortLabel(k)}</span>
                  {k === 'ultracode' ? <Icon name="spark" size={12} className="ustar" /> : null}
                  {live ? <span className="bd-live" title="The level of the session running now">Live</span> : null}
                </span>
              </span>
              <span className="bd-eb" role="cell">
                <MBar value={r.cost} max={max} color={effortColor(k)} hatch={k === 'ultracode'} />
              </span>
              <span className="r bd-ev" role="cell">{money(r.cost)}</span>
              <span className="r bd-ep" role="cell">{shareText(r.cost, costTot)}</span>
              <span className="r bd-em" role="cell" title={`${tokens(r.tokens)} tokens`}>{num(r.messages)}</span>
            </div>
          );
        })}
      </div>
      <div className="bd-msgs">
        <div className="sublab">Share of messages<span className="tn">{num(msgs)} msgs</span></div>
        <MixBar parts={parts} title="Share of messages" className="bd-effshare" />
      </div>
      <div className="hint bd-hi">
        Share of spend at <b>High or above</b>: <span className="tn">{costTot > 0 ? Math.round((hi / costTot) * 100) : 0}%</span>
      </div>
      {coverage(period)}
    </>
  );
}

// ---- Top projects ---------------------------------------------------------------
function ProjectTable({ period }) {
  const phone = useMedia(BP.sm);
  const rows = (period.byProject || []).slice().sort((a, b) => b.cost - a.cost);
  const total = sum(rows, (r) => r.cost);
  const max = rows.length ? Math.max(...rows.map((r) => r.cost)) : 0;
  const [shown, toggle] = useClamp(rows, phone ? 6 : 8, 'projects');
  if (!rows.length) return <Empty title="No project activity in this window" />;
  return (
    <>
      <div className="bd-proj" role="table" aria-label="Spend by project">
        <div className="bd-pr th bd-sr" role="row">
          <span role="columnheader">Project</span>
          <span role="columnheader">Spend</span>
          <span role="columnheader">Share</span>
          <span role="columnheader">Tokens</span>
          <span role="columnheader">Msgs</span>
          <span role="columnheader">Sessions</span>
        </div>
        {shown.map((r) => {
          const special = String(r.project).startsWith('(');
          return (
            <div className={cx('bd-pr', special && 'special')} role="row" key={r.project}>
              <span className="bd-pn" role="cell">
                <Tip
                  className="bd-tip"
                  content={(
                    <>
                      <div className="bd-tip-path">{special ? (r.project === '(other)' ? 'Every project outside the top 30' : 'Sources that record no working directory') : r.project}</div>
                      <div className="muted">{money(r.cost)} · {tokens(r.tokens)} tokens · {num(r.messages)} msgs · {num(r.sessions)} sessions</div>
                    </>
                  )}
                >
                  <span className={cx('t', special && 'italic')} tabIndex={0}>{projectBase(r.project)}</span>
                </Tip>
              </span>
              <span className="bd-pv" role="cell">{money(r.cost)}</span>
              <span className="bd-pp" role="cell">{shareText(r.cost, total)}</span>
              <span className="bd-pm bd-pt" role="cell">{tokens(r.tokens)} tok</span>
              <span className="bd-pm bd-pg" role="cell">{num(r.messages)} msgs</span>
              <span className="bd-pm bd-ps" role="cell" title="Sessions">{num(r.sessions)} sess</span>
              <span className="bd-pb" aria-hidden="true"><MBar value={r.cost} max={max} /></span>
            </div>
          );
        })}
      </div>
      {toggle}
      {coverage(period)}
    </>
  );
}

export default function Breakdown({ id, data, period }) {
  if (!period) return null;
  const nModels = Object.keys(period.byModel || {}).length;
  const nProj = (period.byProject || []).length;
  const an = data && data.activeNow;
  const liveKey = an ? (an.ultracode ? 'ultracode' : an.effort || null) : null;
  const effortSource = data.modesLogged
    ? 'Claude Code ≥ 2.1.212 records the level on each message; older sessions come from /effort commands in the transcripts and from the optional hook.'
    : `Claude Code ≥ 2.1.212 records the level on each message; older sessions come from /effort commands in the transcripts, or run --effort-setup for the optional hook. Ultracode is detected from prompt text.`;
  return (
    <Section id={id} title="Breakdown" meta="Models · effort · projects">
      <Panel
        span={7}
        className="bd-models"
        title="Models"
        ctx={`${nModels} ${nModels === 1 ? 'model' : 'models'} · ${period.label}`}
        info={`Share = the model’s part of the period’s model spend. Effort mix = share of messages at each effort level actually sent (hatched = ultracode, grey = none recorded). ${effortSource} The bolt chip = messages run in fast mode. Effort and speed come from the live logs; archived days keep day and model totals only.`}
      >
        <ModelTable period={period} />
      </Panel>
      <div className="c-5 bd-side">
        <Panel
          className="bd-effort"
          title="Effort"
          ctx={`Share of spend · ${period.label}`}
          info="Spend grouped by the reasoning-effort level recorded on each message (low → max, ultracode, or default when none was set). Covers sessions still in your logs — the long-window archive keeps day/model totals, not per-message effort."
        >
          <EffortPanelBody period={period} liveKey={liveKey} />
        </Panel>
        <Panel
          className="bd-projects"
          title="Top projects"
          ctx={`${nProj} ${nProj === 1 ? 'project' : 'projects'} · ${period.label}`}
          info="Folder the session ran in (working directory); hover or tap a name for the full path. Top 30 by cost; the rest fold into “(other)”, and “(unknown)” = sources that record no working directory. Covers sessions still in your logs."
        >
          <ProjectTable period={period} />
        </Panel>
      </div>
      {multiAccount(data) && period.byAccount ? (
        <Panel
          span={12}
          className="bd-acct"
          title="By account"
          ctx={`${period.label} · Claude Code`}
          info="Claude Code spend split by the Claude account that was signed in at the time (one Claude Code folder, accounts switched with /login). Claude Desktop sessions sign in on their own: they count under the account you set for Claude Desktop (Limits → Plan value), else they stay apart; time before the first sighting, or a switch while the dashboard server was not running, is Unattributed. Archived days keep the split they were sealed with."
        >
          <AccountSplit period={period} accounts={data.accounts} />
        </Panel>
      ) : null}
    </Section>
  );
}
