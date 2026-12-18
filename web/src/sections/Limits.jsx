// =============================================================================
// sections/Limits.jsx — "Limits & budget" (Observatory): the budget gauge, the
// plan value (global / signed-in account / several accounts together) and the
// Claude accounts panel (accounts.jsx). The account-limit meters themselves
// (AccountLimits + its Recheck) live in the Live panel (sections/Live.jsx).
// OWNER: the Limits section engineer. Styles: ./Limits.css, scoped .sec-limits.
//
// PROPS (SectionProps — built in App.jsx):
//   id          'limits' — root <Section id={id} title="Limits & budget" meta=…>
//   data        payload; reads
//                 budget{target,period,label,spent,pct,remaining,resetsAt,state,projected,currency,amount}|null
//                 planValue{configured,cost,label,spend30,multiplier,months[]{key,spend,multiplier,partial,elapsedFraction,fastCredits},
//                        fastCredits30,currency,amount,accounts[]}  (fastCredits = the Claude fast-mode part, paid from usage credits)
//                 accounts{enabled,current,list[],pending,desktopAccount,timelineSince}  (accounts.jsx)
//                 (every amount is USD; currency + amount = the target / price as
//                 entered, so an edit in the same currency shows exactly that)
//                 generatedAt (to tell a post-save refetch from an older poll)
//   thresholds  alert thresholds → the other accounts' MeterBar ticks
//   srcFilter   budget spend follows the source filter (server-side); plan
//               value is account-level
//   period      the selected period — its month bar in Plan value is marked
//   onPeriod    clicking a Plan value month bar selects that month's period
//   viewOnly    a paired phone without edit rights: no Edit / set controls
//   (colorMap, notify, gfx, theme, onStopped, phone, error: unused)
//
// ENDPOINTS (mutations via lib.postJson, which adds X-Pulse: 1):
//   POST /api/budget/set?amount&period&currency  (amount ≤ 0 clears; amount
//                                       in the display currency)
//   POST /api/plan/set?amount&label&currency     (amount ≤ 0 clears both)
//   POST /api/accounts/plan|label|forget          (accounts.jsx)
//   GET  /api/summary[?sources=…]       once after each of those, so the new
//                                       state shows at once instead of on the
//                                       next 10 s poll (same URL App polls)
//
// Layout: Budget c-4 (≤1016: 5 of 12) + Plan value c-8 (≤1016: 7 of 12);
// ≤760 both full width; a lone one (view-only shows only what is configured)
// spans the row. Claude accounts c-12 under them (≥ 2 accounts only).
// viewOnly: an unset budget or plan is not shown (it would only be a form);
// with nothing to show the section renders nothing.
// =============================================================================
import { useEffect, useRef, useState } from 'react';
import { Arc, Section, Panel, Badge, Btn, Seg, InputGroup, Input, Tip, cx } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import { AccountPlanEdit, ClaudeAccounts, SignInBadges, activeKey, multiAccount, planCovers, planTag } from '../accounts.jsx';
import { BRAND, MONTHS, amountText, curPrefix, displayCurrency, dur, money, moneyTarget, multFmt, parseAmount, postJson } from '../lib.js';
import './Limits.css';

function monthLong(key) {
  const y = String(key).slice(0, 4), m = parseInt(String(key).slice(5, 7), 10);
  return (MONTHS[m - 1] || key) + ' ' + y;
}
function monthShort(key) {
  const m = parseInt(String(key).slice(5, 7), 10);
  return MONTHS[m - 1] || String(key);
}

// After a save, fetch the summary once so the panel shows the new state now.
// The fetched payload is used only while it is NEWER than the one App last
// polled (server generatedAt), so the next regular poll takes over cleanly.
function useFreshAfterSave(data, srcFilter) {
  const [fresh, setFresh] = useState(null);
  async function refresh() {
    const key = srcFilter && srcFilter.length ? srcFilter.slice().sort().join(',') : '';
    const r = await fetch('/api/summary' + (key ? '?sources=' + encodeURIComponent(key) : ''), { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (j && isFinite(j.generatedAt)) setFresh(j);
  }
  const cur = fresh && isFinite(data.generatedAt) && fresh.generatedAt > data.generatedAt ? fresh : null;
  return [cur, refresh];
}

// Focus returns to the panel's Edit button once a form closes (keyboard users
// keep their place) — only when focus was inside the form.
function useReturnFocus(editing) {
  const btn = useRef(null);
  const form = useRef(null);
  const hadFocus = useRef(false);
  useEffect(() => {
    if (editing) return undefined;
    if (hadFocus.current && btn.current) btn.current.focus();
    hadFocus.current = false;
    return undefined;
  }, [editing]);
  const track = () => { hadFocus.current = !!(form.current && form.current.contains(document.activeElement)); };
  return { btn, form, track };
}

// ---- budget gauge ---------------------------------------------------------------
// A 270° dial from 0 to TWICE the target, so the target sits at the top under
// its label and both an overspend and a month-end projection past the target
// have room to show. Fill = spent; a tick at the target, a muted tick at the
// even pace for today (month budgets), a dashed arc to the month-end
// projection with a dot at its end; the half past the target carries a faint
// crit wash. Arc draws the dial; a small overlay SVG adds the wash and the dot
// on the same geometry (Arc's radius with marks: size/2 − stroke/2 − 6).
const G_SIZE = 196, G_STROKE = 14, G_PAD = 6;
const gR = G_SIZE / 2 - G_STROKE / 2 - G_PAD;
const gPt = (f) => {
  const a = ((225 + 270 * f) * Math.PI) / 180;
  return [G_SIZE / 2 + gR * Math.sin(a), G_SIZE / 2 - gR * Math.cos(a)];
};
const r2 = (n) => n.toFixed(2);

// Share of the current month elapsed, from the budget's reset (the 1st).
function monthElapsed(resetsAt) {
  if (!resetsAt || !isFinite(resetsAt)) return null;
  const end = new Date(resetsAt);
  const start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
  const span = end - start;
  if (!(span > 0)) return null;
  return Math.max(0, Math.min(1, (Date.now() - start) / span));
}

function budgetTone(pct) { return pct >= 100 ? 'crit' : pct >= 80 ? 'warn' : ''; }
function paceToneOf(budget) {
  const hasPace = budget.projected != null && isFinite(budget.projected);
  if (!hasPace) return '';
  return budget.projected >= budget.target ? 'crit' : budget.projected >= budget.target * 0.8 ? 'warn' : '';
}

function BudgetGauge({ budget }) {
  const pct = isFinite(budget.pct) ? budget.pct : 0;
  const scale = budget.target > 0 ? budget.target * 2 : 1;
  const bf = Math.max(0, Math.min(1, (budget.spent || 0) / scale));
  const hasPace = budget.projected != null && isFinite(budget.projected) && budget.target > 0;
  const pf = hasPace ? Math.max(0, Math.min(1, budget.projected / scale)) : null;
  const tone = budgetTone(pct);
  const paceTone = paceToneOf(budget);
  const pacePct = hasPace ? Math.round((budget.projected / budget.target) * 100) : null;
  const el = budget.period === 'week' ? null : monthElapsed(budget.resetsAt);
  const marks = [{ at: 0.5 }];
  if (el != null && el > 0.01 && el < 0.99) marks.push({ at: el / 2, tone: 'mute' });
  const [x0, y0] = gPt(0.5), [x1, y1] = gPt(1);
  const [dx, dy] = hasPace && pf > bf + 0.005 ? gPt(pf) : [null, null];
  const [lx, ly] = gPt(0), [rx] = gPt(1);
  return (
    <div className="g-wrap">
      <span className="mlabel g-top">Budget {moneyTarget(budget.target)}</span>
      <div className="g-dial" style={{ width: G_SIZE, height: G_SIZE }}>
        <Arc
          value={bf}
          sweep={270}
          size={G_SIZE}
          stroke={G_STROKE}
          tone={tone || 'accent'}
          marks={marks}
          proj={hasPace ? pf : null}
          projTone={paceTone || 'mute'}
          label={`Budget ${Math.round(pct)}% used of ${moneyTarget(budget.target)}${hasPace ? `; on pace for ${pacePct}%` : ''}`}
        >
          <span className={cx('fig', 'fig-ring', tone && 'is-' + tone)}>{Math.round(pct)}%</span>
          <span className="g-sub">of {moneyTarget(budget.target)} used</span>
        </Arc>
        <svg className="g-over" viewBox={`0 0 ${G_SIZE} ${G_SIZE}`} width={G_SIZE} height={G_SIZE} aria-hidden="true">
          <path className="g-wash" d={`M${r2(x0)} ${r2(y0)} A${r2(gR)} ${r2(gR)} 0 0 1 ${r2(x1)} ${r2(y1)}`} strokeWidth={G_STROKE} />
          {dx != null ? <circle className={cx('g-dot', paceTone)} cx={r2(dx)} cy={r2(dy)} r="5" /> : null}
        </svg>
        <span className="g-end mmeta" style={{ left: Math.round(lx), top: Math.round(ly + G_STROKE / 2 + 2) }} aria-hidden="true">{moneyTarget(0)}</span>
        <span className="g-end mmeta" style={{ left: Math.round(rx), top: Math.round(ly + G_STROKE / 2 + 2) }} aria-hidden="true">{moneyTarget(scale)}</span>
      </div>
    </div>
  );
}

const BUDGET_INFO_MONTH = 'Your spend target for the calendar month; it resets on the 1st. “On pace for” is a straight-line month-end projection from the spend so far. Amber from 80% of the target, red once it is reached. Counts the sources selected in the filter.';
const BUDGET_INFO_WEEK = 'Your spend target for the trailing 7 days — a rolling window with no hard reset, so there is no pace projection. Amber from 80% of the target, red once it is reached. Counts the sources selected in the filter.';

function BudgetPanel({ budget, filtered, onSaved, viewOnly, className }) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState('');
  const [period, setPeriod] = useState('month');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const { btn, form, track } = useReturnFocus(editing);

  function open() {
    setAmount(budget ? amountText(budget.target, budget.amount, budget.currency) : '');
    setPeriod(budget ? budget.period : 'month');
    setErr(null);
    setEditing(true);
  }
  function cancel() { track(); setEditing(false); setErr(null); }
  async function save(clear) {
    const amt = clear ? 0 : parseAmount(amount);
    if (!clear && !(amt > 0)) return;
    track();
    setBusy(true); setErr(null);
    try {
      await postJson('/api/budget/set?amount=' + (isFinite(amt) ? amt : 0) + '&period=' + period
        + '&currency=' + displayCurrency().code);
      try { await onSaved(); } catch (_) { /* the next poll brings it */ }
      setEditing(false);
      if (clear) setAmount('');
    } catch (e) {
      setErr(e && e.message ? e.message : 'Could not save');
    }
    setBusy(false);
  }

  const showForm = editing || !budget;
  const ctxParts = [];
  if (budget && !editing) ctxParts.push(budget.label);
  if (filtered) ctxParts.push('selected sources');
  const ctx = ctxParts.length ? ctxParts.join(' · ') : null;
  const actions = budget && !editing && !viewOnly
    ? <Btn ref={btn} size="sm" icon="edit" aria-label="Edit budget" onClick={open}>Edit</Btn>
    : null;

  // View-only device: a set budget shows its gauge; an unset one is just a form.
  if (showForm && viewOnly) return null;
  if (showForm) {
    const valid = parseAmount(amount) > 0;
    return (
      <Panel title="Budget" info={period === 'week' ? BUDGET_INFO_WEEK : BUDGET_INFO_MONTH} ctx={ctx} className={cx('lim-budget', className)}>
        <div
          className="lim-form"
          ref={form}
          onKeyDown={(e) => { if (e.key === 'Escape' && budget) { e.preventDefault(); cancel(); } }}
        >
          {!budget ? (
            <p className="hint">Set a spend target for the calendar month or a rolling 7 days. The gauge turns amber at 80% and red once it is reached.</p>
          ) : null}
          <div className="lf-row">
            <InputGroup
              prefix={curPrefix().trim()}
              className="lf-amt"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="1,200"
              aria-label={'Budget amount in ' + displayCurrency().code}
              value={amount}
              autoFocus={editing}
              readOnly={busy}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(false); } }}
            />
            <Seg
              label="Budget period"
              value={period}
              onChange={setPeriod}
              options={[{ value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }]}
            />
          </div>
          <div className="formacts">
            <Btn size="sm" variant="primary" disabled={busy || !valid} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save'}</Btn>
            {budget ? <Btn size="sm" variant="ghost" disabled={busy} onClick={() => save(true)}>Clear</Btn> : null}
            {budget ? <Btn size="sm" variant="ghost" disabled={busy} onClick={cancel}>Cancel</Btn> : null}
            {err ? <span className="hint lf-err" role="alert">{err}</span> : null}
          </div>
        </div>
      </Panel>
    );
  }

  const over = budget.state === 'over' || budget.spent > budget.target;
  const hasPace = budget.projected != null && isFinite(budget.projected);
  const paceTone = paceToneOf(budget);
  const tone = budgetTone(isFinite(budget.pct) ? budget.pct : 0);
  const msLeft = budget.resetsAt ? budget.resetsAt - Date.now() : null;
  const resetDate = budget.resetsAt ? new Date(budget.resetsAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null;
  const passBy = hasPace && !over && budget.projected > budget.target ? budget.projected - budget.target : null;
  return (
    <Panel
      title="Budget"
      info={budget.period === 'week' ? BUDGET_INFO_WEEK : BUDGET_INFO_MONTH}
      ctx={ctx}
      actions={actions}
      className={cx('lim-budget', className)}
      bodyClassName="lb-b"
    >
      <div className="lb">
        <BudgetGauge budget={budget} />
        <div className="lb-side">
          <dl className="lb-kv">
            <div>
              <dt><i className={cx('lb-sw', 'fill', tone)} aria-hidden="true" />Spent</dt>
              <dd>{money(budget.spent)}</dd>
            </div>
            {over ? (
              <div>
                <dt><i className="lb-sw over" aria-hidden="true" />Over by</dt>
                <dd className="crit">{money(budget.spent - budget.target)}</dd>
              </div>
            ) : (
              <div>
                <dt><i className="lb-sw track" aria-hidden="true" />Remaining</dt>
                <dd>{money(budget.remaining)}</dd>
              </div>
            )}
            {hasPace ? (
              <div>
                <dt><i className={cx('lb-sw', 'pace', paceTone)} aria-hidden="true" />Month-end pace</dt>
                <dd className={paceTone} title="On pace for: a straight-line month-end projection">~{money(budget.projected)}</dd>
              </div>
            ) : null}
            <div>
              <dt><i className="lb-sw none" aria-hidden="true" />{msLeft != null ? 'Resets' : 'Window'}</dt>
              <dd>
                {msLeft != null
                  ? (msLeft > 0 ? <>{resetDate}<span className="lb-in"> · in {dur(msLeft)}</span></> : 'now')
                  : 'rolling 7 days'}
              </dd>
            </div>
          </dl>
          {passBy != null ? (
            <p className="lb-chip" role="note">
              <Icon name="arrowup" size={14} />
              <span>On pace to pass the budget by {money(passBy)}</span>
            </p>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}

// ---- plan value ------------------------------------------------------------------
const PLAN_INFO = `Every tool ${BRAND} tracks — Claude Code, Codex, Gemini CLI, Continue, Cline, Roo — repriced at each provider’s API list prices over the last 30 days and divided by what you pay for the plan each month. Always all sources: the source filter narrows the dashboard, not what your subscription costs. Not a bill and not a counterfactual — your plan never covered the non-Claude tools, and sources that record only local estimates (Continue) or their own cost (Cline, Roo) are folded in as-is. Claude Code fast mode is included too, though a Claude subscription pays for it from usage credits, not the plan (the amount is on the card, for days still in your logs). So is other usage billed to usage credits — work past your limits, or Fable where your plan or seat tier bills it to credits — which ${BRAND} can’t tell apart locally. Codex Fast counts against your ChatGPT plan.`;

function monthTip(m, mult) {
  if (!m.partial) {
    return <><b>{monthLong(m.key)}</b><br />{money(m.spend)} of list-priced usage · {multFmt(mult)} the plan cost</>;
  }
  const el = typeof m.elapsedFraction === 'number' ? m.elapsedFraction : null;
  // Too little of the month elapsed for a straight-line pace to mean anything.
  const pace = el != null && el >= 0.05 ? <><br />on pace for ~{money(m.spend / el)}</> : null;
  return (
    <>
      <b>{monthLong(m.key)}</b> · month so far{el != null ? ` (${Math.round(el * 100)}% elapsed)` : ''}
      <br />{money(m.spend)} of list-priced usage · {multFmt(mult)} the plan cost so far{pace}
    </>
  );
}

// "Multiple by month": one bar per calendar month against the dashed 1×
// break-even line; the month so far hatched. A month bar is also a shortcut:
// clicking it (or Enter/Space on it) selects that calendar month as the
// dashboard period, when the payload has it.
function PlanMonths({ months, cost, selectable, current, onPeriod }) {
  const mults = months.map((m) => (m.multiplier != null && isFinite(m.multiplier) ? m.multiplier : cost > 0 ? m.spend / cost : 0));
  const top = Math.max(1.25, ...mults);
  const H = 80; // % of the plot the tallest bar may use; the rest holds its value label
  const be = (1 / top) * H;
  const anyPartial = months.some((m) => m.partial);
  return (
    <div className="pv-r">
      <span className="mlabel">Multiple by month</span>
      <div className="pm-wrap">
        <div className="pm" role="group" aria-label="Monthly multiple of the plan cost against the 1× break-even line" style={{ '--pm-n': months.length }}>
          <span className="pm-be" style={{ bottom: be.toFixed(1) + '%' }} aria-hidden="true" />
          {months.map((m, i) => {
            const pick = selectable(m.key);
            return (
              <Tip key={m.key} content={monthTip(m, mults[i])}>
                <span
                  className={cx('pm-col', pick && 'pick', current === m.key && 'on', (m.partial || i === months.length - 1) && 'last')}
                  tabIndex={0}
                  role={pick ? 'button' : undefined}
                  aria-pressed={pick ? current === m.key : undefined}
                  aria-label={`${monthLong(m.key)}${m.partial ? ' so far' : ''}: ${multFmt(mults[i])} the plan cost, ${money(m.spend)}${pick ? '. Select to show this month' : ''}`}
                  onClick={pick ? () => onPeriod(m.key) : undefined}
                  onKeyDown={pick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPeriod(m.key); } } : undefined}
                >
                  <span
                    className={cx('pm-bar', m.partial && 'partial')}
                    style={{ height: Math.max(1.5, (mults[i] / top) * H).toFixed(1) + '%' }}
                  >
                    <span className="pm-val">{multFmt(mults[i])}</span>
                  </span>
                </span>
              </Tip>
            );
          })}
        </div>
        <div className="pm-x" aria-hidden="true" style={{ '--pm-n': months.length }}>
          {months.map((m) => <span key={m.key} className={cx(current === m.key && 'on', m.partial && 'now')}>{monthShort(m.key)}</span>)}
        </div>
      </div>
      <div className="pm-legend" aria-hidden="true">
        <span><i className="pl-be" />1× break-even</span>
        {anyPartial ? <span><i className="pl-now" />Month to date</span> : null}
      </div>
    </div>
  );
}

// One plan's line under the big multiple: name + badges, multiple, a thin bar
// (the multiple on a scale shared by the panel, the 1× break-even marked),
// "used" and the plan cost. `showMult={false}` leaves the multiple to the figure above.
function PlanRow({ name, badges, mult, showMult = true, spend, cost, top, actions }) {
  const m = mult != null && isFinite(mult) ? mult : null;
  const w = m != null && top > 0 ? Math.max(0, Math.min(1, m / top)) : 0;
  return (
    <>
      <div className="pr-h">
        <span className="pr-name">
          <span className="pr-label">{name}</span>
          {badges}
        </span>
        {m != null && showMult ? <span className="pr-mult fig fig-row">{multFmt(m)}</span> : null}
        {actions || null}
      </div>
      <span className="pr-bar" aria-hidden="true">
        <i className={cx('pr-f', m != null && m < 1 && 'under')} style={{ width: (w * 100).toFixed(1) + '%' }} />
        {top > 0 ? <i className="pr-be" style={{ left: ((1 / top) * 100).toFixed(1) + '%' }} /> : null}
      </span>
      <span className="pr-foot mmeta"><span>{money(spend)} used</span><span>{moneyTarget(cost)}/mo</span></span>
    </>
  );
}
const rowTop = (mults) => Math.max(1.25, ...mults.filter((m) => m != null && isFinite(m))) * 1.12;

// The big figure: the multiple (accent; < 1× stays neutral, never red) and
// what it is a multiple of.
function PlanFigure({ mult, caption }) {
  const under = mult != null && mult < 1;
  return (
    <div className="pv-fig">
      <span className={cx('fig', 'fig-hero', 'pv-mult', under && 'under')}>{multFmt(mult)}</span>
      <span className="pv-cap">{caption}</span>
    </div>
  );
}

function AcctBadges({ acct, row, accounts }) {
  return (
    <>
      {acct && planTag(acct) ? <span className="pr-plan">{planTag(acct)}</span> : null}
      <SignInBadges accounts={accounts} k={acct && acct.key} />
      {row && row.desktop && !(accounts && accounts.desktopCurrent) ? <Badge title="Claude Desktop’s spend counts toward this account’s plan value">Claude Desktop</Badge> : null}
    </>
  );
}

// The in-use Claude account's own plan value (2.7.2; Claude Desktop's account
// while that is the one in use, 3.0.5): when that account has
// a plan cost (set on its Claude accounts row), the main card follows it — a
// /logout + /login to another account switches the card with it. Without one
// the card shows the plan set here, as before.
function signedInPlan(src) {
  const a = src && src.accounts;
  const pv = src && src.planValue;
  const key = activeKey(a);
  if (!a || !a.enabled || !key || !pv || !Array.isArray(pv.accounts)) return null;
  const row = pv.accounts.find((r) => r && r.key === key);
  const acct = (a.list || []).find((x) => x && x.key === key);
  return row && row.configured && acct ? { row, acct, accounts: a } : null;
}

// Two or more Claude accounts with a plan cost of their own (2.7.4): the card
// shows them together — every configured account's spend over the sum of
// their plan costs, then one line per account. Each account's spend already
// holds the Claude Desktop usage recorded under it (the unrecorded part goes to
// the one account marked for it), so the sum counts nothing twice. Accounts without a plan cost stay out of both sums.
function multiPlans(src) {
  const a = src && src.accounts;
  const pv = src && src.planValue;
  if (!a || !a.enabled || !pv || !Array.isArray(pv.accounts)) return null;
  const list = a.list || [];
  const rows = [];
  for (const row of pv.accounts) {
    if (!row || !row.configured || !(row.cost > 0)) continue;
    const acct = list.find((x) => x && x.key === row.key);
    if (acct) rows.push({ row, acct, current: row.key === activeKey(a) });
  }
  if (rows.length < 2) return null;
  rows.sort((x, y) => (y.current - x.current) || (y.row.cost - x.row.cost) || String(x.acct.label).localeCompare(String(y.acct.label)));
  const cost = rows.reduce((s, r) => s + r.row.cost, 0);
  const spend30 = rows.reduce((s, r) => s + (r.row.spend30 || 0), 0);
  // Months: the same keys for every account (one server pass), summed per key.
  const byKey = new Map();
  for (const { row } of rows) {
    for (const m of Array.isArray(row.months) ? row.months : []) {
      if (!m || !m.key) continue;
      const t = byKey.get(m.key) || { key: m.key, spend: 0 };
      t.spend += m.spend || 0;
      if (m.partial) { t.partial = true; t.elapsedFraction = m.elapsedFraction; }
      byKey.set(m.key, t);
    }
  }
  const months = [...byKey.values()]
    .sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
    .map((m) => ({ ...m, multiplier: m.spend / cost }));
  return { rows, cost, spend30, multiplier: spend30 / cost, months, accounts: a, what: planCovers(rows.map((r) => r.row).find((r) => r.desktop || r.desktopSeen)) };
}

// The "Everything tracked" line under an account-based card: the global plan's
// multiple, when one is set.
function GlobalLine({ plan }) {
  if (!(plan && plan.configured && plan.multiplier != null)) return null;
  return (
    <p className="hint pv-h">
      Everything {BRAND} tracks: {multFmt(plan.multiplier)} against {moneyTarget(plan.cost)}/mo{plan.label ? ` (${plan.label})` : ''}.
    </p>
  );
}

function PlanLayout({ months, cost, periodKeys, current, onPeriod, children }) {
  return (
    <div className={cx('pv', !months.length && 'solo')}>
      <div className="pv-l">{children}</div>
      {months.length ? (
        <PlanMonths
          months={months}
          cost={cost}
          current={current}
          selectable={(k) => typeof onPeriod === 'function' && periodKeys.has(k)}
          onPeriod={onPeriod}
        />
      ) : null}
    </div>
  );
}

function MultiPlanPanel({ multi, plan, onSaved, periodKeys, current, onPeriod, viewOnly, className }) {
  const [editing, setEditing] = useState(null);
  const { rows, months } = multi;
  const under = multi.multiplier < 1;
  const { what } = multi;
  const top = rowTop(rows.map((r) => r.row.multiplier));
  return (
    <Panel
      title="Plan value"
      ctx={rows.length + ' Claude accounts'}
      info={`Every Claude account with a plan cost of its own (set under Claude accounts), together: their ${what} usage over the last 30 days, repriced at API list prices, divided by what the plans cost added up. Below, each account on its own. Claude Desktop counts toward the account its sessions recorded. Accounts with no plan cost are left out.`}
      className={cx('lim-plan', className)}
      bodyClassName="lim-plan-b"
    >
      <PlanLayout months={months} cost={multi.cost} periodKeys={periodKeys} current={current} onPeriod={onPeriod}>
        <PlanFigure mult={multi.multiplier} caption={under ? 'of your plans’ combined cost' : 'your plans’ combined cost'} />
        <p className="pv-h">
          <b>{money(multi.spend30)}</b> of list-priced {what} usage in 30 days against <b>{moneyTarget(multi.cost)}/mo</b> in plans.
        </p>
        <ul className="pv-rows" aria-label="Plan value per Claude account">
          {rows.map(({ row, acct, current: cur }) => (
            <li key={row.key} className={cx('pv-row', editing === row.key && 'editing', cur && 'cur')}>
              {editing === row.key ? (
                <AccountPlanEdit acct={acct} row={row} onSaved={onSaved} onCancel={() => setEditing(null)} />
              ) : (
                <PlanRow
                  name={acct.label}
                  badges={<AcctBadges acct={acct} row={row} accounts={multi.accounts} />}
                  mult={row.multiplier}
                  spend={row.spend30}
                  cost={row.cost}
                  top={top}
                  actions={viewOnly ? null : (
                    <Btn size="sm" variant="ghost" icon="edit" className="pr-edit" aria-label={`Edit plan cost for ${acct.label}`} title="Edit plan cost" onClick={() => setEditing(row.key)} />
                  )}
                />
              )}
            </li>
          ))}
        </ul>
        <GlobalLine plan={plan} />
      </PlanLayout>
    </Panel>
  );
}

function AccountPlanPanel({ active, plan, onSaved, periodKeys, current, onPeriod, viewOnly, className }) {
  const [editing, setEditing] = useState(false);
  const { row, acct } = active;
  const months = Array.isArray(row.months) ? row.months.filter((m) => m && m.key) : [];
  const under = row.multiplier != null && row.multiplier < 1;
  const what = planCovers(row);
  return (
    <Panel
      title={'Plan value · ' + acct.label}
      ctx="account in use"
      info={`Follows the Claude account in use (Claude Code’s login, or Claude Desktop’s while you work there): its ${what} usage over the last 30 days, repriced at API list prices, divided by the plan cost set for that account under Claude accounts. Switch accounts and this card switches with them. An account with no plan cost of its own shows the plan set for everything instead.`}
      actions={viewOnly || editing ? null : <Btn size="sm" icon="edit" aria-label={`Edit plan cost for ${acct.label}`} onClick={() => setEditing(true)}>Edit</Btn>}
      className={cx('lim-plan', className)}
      bodyClassName="lim-plan-b"
    >
      {editing ? (
        <div className="lim-form">
          <AccountPlanEdit acct={acct} row={row} onSaved={onSaved} onCancel={() => setEditing(false)} />
        </div>
      ) : (
        <PlanLayout months={months} cost={row.cost} periodKeys={periodKeys} current={current} onPeriod={onPeriod}>
          <PlanFigure mult={row.multiplier} caption={under ? 'of this plan’s cost' : 'this plan’s cost'} />
          <p className="pv-h">
            <b>{money(row.spend30)}</b> of list-priced {what} usage in 30 days against <b>{moneyTarget(row.cost)}/mo</b>.
          </p>
          <div className="pv-rows solo">
            <div className="pv-row cur">
              <PlanRow
                name={acct.label}
                badges={<AcctBadges acct={acct} row={row} accounts={active.accounts} />}
                mult={row.multiplier}
                showMult={false}
                spend={row.spend30}
                cost={row.cost}
                top={rowTop([row.multiplier])}
              />
            </div>
          </div>
          <GlobalLine plan={plan} />
        </PlanLayout>
      )}
    </Panel>
  );
}

function PlanPanel({ plan, active, multi, ...rest }) {
  if (multi) return <MultiPlanPanel multi={multi} plan={plan} {...rest} />;
  if (active) return <AccountPlanPanel active={active} plan={plan} {...rest} />;
  return <GlobalPlanPanel plan={plan} {...rest} />;
}

function GlobalPlanPanel({ plan, onSaved, periodKeys, current, onPeriod, viewOnly, className }) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const { btn, form, track } = useReturnFocus(editing);
  if (!plan) return null; // a server without the planValue block — stay silent

  function open() {
    setAmount(plan.cost ? amountText(plan.cost, plan.amount, plan.currency) : '');
    setLabel(plan.label || '');
    setErr(null);
    setEditing(true);
  }
  function cancel() { track(); setEditing(false); setErr(null); }
  async function save(clear) {
    const amt = clear ? 0 : parseAmount(amount);
    if (!clear && !(amt > 0)) return;
    track();
    setBusy(true); setErr(null);
    try {
      await postJson('/api/plan/set?amount=' + (isFinite(amt) ? amt : 0)
        + '&label=' + encodeURIComponent(clear ? '' : label.trim())
        + '&currency=' + displayCurrency().code);
      try { await onSaved(); } catch (_) { /* the next poll brings it */ }
      setEditing(false);
      if (clear) { setAmount(''); setLabel(''); }
    } catch (e) {
      setErr(e && e.message ? e.message : 'Could not save');
    }
    setBusy(false);
  }

  if ((editing || !plan.configured) && viewOnly) return null;
  if (editing || !plan.configured) {
    const valid = parseAmount(amount) > 0;
    return (
      <Panel title="Plan value" info={PLAN_INFO} className={cx('lim-plan', className)}>
        <div
          className="lim-form"
          ref={form}
          onKeyDown={(e) => { if (e.key === 'Escape' && plan.configured) { e.preventDefault(); cancel(); } }}
        >
          {!plan.configured ? (
            <p className="hint">
              {plan.spend30 > 0
                ? <>You ran <b>{money(plan.spend30)}</b> of list-priced usage across all tracked tools in the last 30 days. Enter what your plan costs to see it as a multiple.</>
                : <>Enter what your subscription costs each month to see your usage across all tracked tools as a multiple of it.</>}
            </p>
          ) : null}
          <div className="lf-row">
            <InputGroup
              prefix={curPrefix().trim()}
              suffix="/mo"
              className="lf-amt"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="200"
              aria-label={'Plan cost per month in ' + displayCurrency().code}
              value={amount}
              autoFocus={editing}
              readOnly={busy}
              onChange={(e) => setAmount(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(false); } }}
            />
            <Input
              className="lf-name"
              type="text"
              maxLength={40}
              autoComplete="off"
              placeholder="Plan name, e.g. Ultra"
              aria-label="Plan name (optional)"
              value={label}
              readOnly={busy}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(false); } }}
            />
          </div>
          <div className="formacts">
            <Btn size="sm" variant="primary" disabled={busy || !valid} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save'}</Btn>
            {plan.configured ? <Btn size="sm" variant="ghost" disabled={busy} onClick={() => save(true)}>Clear</Btn> : null}
            {plan.configured ? <Btn size="sm" variant="ghost" disabled={busy} onClick={cancel}>Cancel</Btn> : null}
            {err ? <span className="hint lf-err" role="alert">{err}</span> : null}
          </div>
        </div>
      </Panel>
    );
  }

  const under = plan.multiplier != null && plan.multiplier < 1;
  const months = Array.isArray(plan.months) ? plan.months.filter((m) => m && m.key) : [];
  return (
    <Panel
      title={'Plan value' + (plan.label ? ' · ' + plan.label : '')}
      info={PLAN_INFO}
      ctx="all sources"
      actions={viewOnly ? null : <Btn ref={btn} size="sm" icon="edit" aria-label="Edit plan cost" onClick={open}>Edit</Btn>}
      className={cx('lim-plan', className)}
      bodyClassName="lim-plan-b"
    >
      <PlanLayout months={months} cost={plan.cost} periodKeys={periodKeys} current={current} onPeriod={onPeriod}>
        <PlanFigure mult={plan.multiplier} caption={under ? 'of your plan’s cost' : 'your plan’s cost'} />
        <p className="pv-h">
          <b>{money(plan.spend30)}</b> of list-priced usage in 30 days against <b>{moneyTarget(plan.cost)}/mo</b>.
        </p>
        <div className="pv-rows solo">
          <div className="pv-row">
            <PlanRow
              name={plan.label || 'Your plan'}
              mult={plan.multiplier}
              showMult={false}
              spend={plan.spend30}
              cost={plan.cost}
              top={rowTop([plan.multiplier])}
            />
          </div>
        </div>
        {plan.fastCredits30 > 0 ? (
          // Claude fast mode: in the spend above, but paid from usage credits, not the plan.
          <p className="hint pv-h">
            Includes <b>{money(plan.fastCredits30)}</b> of Claude fast mode, which a Claude subscription pays from usage credits, not the plan.
          </p>
        ) : null}
      </PlanLayout>
    </Panel>
  );
}

// ---- section ------------------------------------------------------------------------
export default function Limits({ id, data, period, thresholds, srcFilter, onPeriod, viewOnly }) {
  const [fresh, refresh] = useFreshAfterSave(data, srcFilter);
  const src = fresh || data;
  const th = thresholds && thresholds.length ? thresholds : [80, 95];
  const filtered = !!(srcFilter && srcFilter.length);
  const active = signedInPlan(src);
  const multi = multiPlans(src);
  const plan = src.planValue;
  // View-only (a paired phone) hides an unset budget / plan (both are only a
  // form): a lone remaining card spans the row, and with nothing at all to
  // show the section stays out of the page (the rail skips a missing section).
  const showBudget = !viewOnly || !!src.budget;
  const showPlan = !!plan && (!viewOnly || !!plan.configured || !!active || !!multi);
  const showAccounts = multiAccount(src);
  if (!showBudget && !showPlan && !showAccounts) return null;
  const both = showBudget && showPlan;
  return (
    <Section
      id={id}
      title="Limits & budget"
      meta={filtered ? 'the budget follows the source filter · plan value is account-level' : 'plan value is account-level · not affected by the source filter'}
    >
      {showBudget ? (
        <BudgetPanel
          budget={src.budget || null}
          filtered={filtered}
          onSaved={refresh}
          viewOnly={viewOnly}
          className={both ? 'c-4 lg-5' : 'c-12 wide'}
        />
      ) : null}
      {showPlan ? (
        <PlanPanel
          plan={plan}
          active={active}
          multi={multi}
          onSaved={refresh}
          periodKeys={new Set((data.periods || []).map((p) => p.key))}
          current={period ? period.key : null}
          onPeriod={onPeriod}
          viewOnly={viewOnly}
          className={both ? 'c-8 lg-7' : 'c-12'}
        />
      ) : null}
      <ClaudeAccounts className="c-12" data={src} thresholds={th} viewOnly={viewOnly} onSaved={refresh} />
    </Section>
  );
}
