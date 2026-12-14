// =============================================================================
// sections/Limits.jsx — "Limits & budget": account meters, Codex account
// tokens, budget gauge, plan value.
// OWNER: the Limits section engineer. Styles: ./Limits.css, scoped .sec-limits.
//
// PROPS (SectionProps — built in App.jsx):
//   id          'limits' — root <Section id={id} title="Limits & budget" meta=…>
//   data        payload; reads
//                 meters{enabled,status,buckets[]{key,label,pct,resetsAt,stale,projLeftAtReset},
//                        lastGoodAt,fetchedAt,error}  (status: ok|loading|no-login|expired|error|rate-limited)
//                 codexMeters{asOf,source,buckets[]{key,label,pct,resetsAt,stale,asOf,windowMinutes,source},
//                        planType?,credits?{hasCredits,unlimited,balance},reachedType?,reachedAt?,extra?[]}
//                 codexUsage{enabled,status,stats{todayTokens,last7Tokens,last30Tokens (null = history
//                        unavailable),lifetimeTokens,peakDailyTokens,currentStreakDays,longestStreakDays,
//                        totalThreads,statsAsOf,partial,buckets[]},lastGoodAt,error,limits{status,fetchedAt,…}}
//                 budget{target,period,label,spent,pct,remaining,resetsAt,state,projected,currency,amount}|null
//                 planValue{configured,cost,label,spend30,multiplier,months[]{key,spend,multiplier,partial,elapsedFraction,fastCredits},
//                        fastCredits30,currency,amount}  (fastCredits = the Claude fast-mode part, paid from usage credits)
//                 (every amount is USD; currency + amount = the target / price as
//                 entered, so an edit in the same currency shows exactly that)
//                 generatedAt (to tell a post-save refetch from an older poll)
//   thresholds  alert thresholds → MeterBar ticks + lib.meterTone colours
//   srcFilter   budget spend follows the source filter (server-side); plan
//               value and meters are account-level
//   period      the selected period — its month bar in Plan value is marked
//   onPeriod    clicking a Plan value month bar selects that month's period
//   (colorMap, notify, gfx, theme, onStopped: unused)
//
// ENDPOINTS (mutations via lib.postJson, which adds X-Pulse: 1):
//   POST /api/meters/recheck            (Connect card "Recheck now")
//   POST /api/budget/set?amount&period&currency  (amount ≤ 0 clears; amount
//                                       in the display currency)
//   POST /api/plan/set?amount&label&currency     (amount ≤ 0 clears both)
//   GET  /api/summary[?sources=…]       once after each of those, so the new
//                                       state shows at once instead of on the
//                                       next 10 s poll (same URL App polls)
//
// Layout: c-8 "Account limits" panel (meters.jsx) + c-4 stack (Budget gauge,
// Plan value). ≤1360 the stack goes full width as two columns; ≤760 one.
// viewOnly (a paired phone): no Edit / set / recheck controls; an unset budget
// or plan is not shown, and with neither set the meters panel is c-12.
// =============================================================================
import { useEffect, useRef, useState } from 'react';
import { Section, Panel, Badge, Btn, Seg, InputGroup, Input, Tip, cx } from '../ui.jsx';
import { AccountLimits } from '../meters.jsx';
import { AccountPlanEdit, ClaudeAccounts, signedInLabel } from '../accounts.jsx';
import { BRAND, MONTHS, amountText, curPrefix, displayCurrency, dur, launchInfo, money, moneyTarget, multFmt, parseAmount, postJson } from '../lib.js';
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

// ---- budget gauge -------------------------------------------------------------
const R = 70, CX = 86, CY = 84;
const arcPt = (f) => { const a = Math.PI * (1 - f); return [CX + R * Math.cos(a), CY - R * Math.sin(a)]; };
const arcD = (f0, f1) => {
  const [x0, y0] = arcPt(f0), [x1, y1] = arcPt(f1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
function tickLine(f) {
  const a = Math.PI * (1 - f);
  const p = (r) => [CX + r * Math.cos(a), CY - r * Math.sin(a)];
  const [x0, y0] = p(R - 10), [x1, y1] = p(R + 10);
  return <line className="g-tick" x1={x0.toFixed(2)} y1={y0.toFixed(2)} x2={x1.toFixed(2)} y2={y1.toFixed(2)} />;
}

function BudgetGauge({ budget }) {
  const pct = isFinite(budget.pct) ? budget.pct : 0;
  const bf = Math.max(0, Math.min(1, pct / 100));
  const hasPace = budget.projected != null && isFinite(budget.projected) && budget.target > 0;
  const pf = hasPace ? Math.max(0, Math.min(1, budget.projected / budget.target)) : null;
  const tone = pct >= 100 ? 'crit' : pct >= 80 ? 'warn' : '';
  const paceTone = !hasPace ? '' : budget.projected >= budget.target ? 'crit' : budget.projected >= budget.target * 0.8 ? 'warn' : '';
  const [px, py] = hasPace ? arcPt(pf) : [0, 0];
  const pacePct = hasPace ? Math.round((budget.projected / budget.target) * 100) : null;
  return (
    <svg
      className={cx('gauge-svg', tone)}
      viewBox="0 0 172 100"
      role="img"
      aria-label={`Budget ${Math.round(pct)}% used of ${moneyTarget(budget.target)}${hasPace ? `; on pace for ${pacePct}%` : ''}`}
    >
      <path className="g-track" d={arcD(0, 1)} />
      {hasPace && pf > bf + 0.005 ? <path className="g-proj" d={arcD(bf, pf)} /> : null}
      {bf > 0.002 ? <path className="g-fill" d={arcD(0, bf)} /> : null}
      {tickLine(0.8)}
      {hasPace ? <circle className={cx('g-pace', paceTone)} cx={px.toFixed(2)} cy={py.toFixed(2)} r="5" /> : null}
      <text className="g-pct" x={CX} y={CY - 14}>{Math.round(pct)}%</text>
      <text className="g-sub" x={CX} y={CY + 4}>of {moneyTarget(budget.target)} used</text>
    </svg>
  );
}

const BUDGET_INFO_MONTH = 'Your spend target for the calendar month; it resets on the 1st. “On pace for” is a straight-line month-end projection from the spend so far. Amber from 80% of the target, red once it is reached. Counts the sources selected in the filter.';
const BUDGET_INFO_WEEK = 'Your spend target for the trailing 7 days — a rolling window with no hard reset, so there is no pace projection. Amber from 80% of the target, red once it is reached. Counts the sources selected in the filter.';

function BudgetPanel({ budget, filtered, onSaved, viewOnly }) {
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
  const ctx = filtered ? 'selected sources' : null;
  const title = budget && !editing ? `Budget · ${budget.label}` : 'Budget';
  const actions = budget && !editing && !viewOnly
    ? <Btn ref={btn} size="sm" variant="ghost" icon="edit" aria-label="Edit budget" onClick={open}>Edit</Btn>
    : null;

  // View-only device: a set budget shows its gauge; an unset one is just a form.
  if (showForm && viewOnly) return null;
  if (showForm) {
    const valid = parseAmount(amount) > 0;
    return (
      <Panel title={title} info={period === 'week' ? BUDGET_INFO_WEEK : BUDGET_INFO_MONTH} ctx={ctx} className="lim-budget">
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
  const paceTone = !hasPace ? '' : budget.projected >= budget.target ? 'crit' : budget.projected >= budget.target * 0.8 ? 'warn' : '';
  const msLeft = budget.resetsAt ? budget.resetsAt - Date.now() : null;
  return (
    <Panel
      title={title}
      info={budget.period === 'week' ? BUDGET_INFO_WEEK : BUDGET_INFO_MONTH}
      ctx={ctx}
      actions={actions}
      className="lim-budget"
    >
      <div className="gauge">
        <BudgetGauge budget={budget} />
        <dl className="facts">
          <div><dt>Spent</dt><dd>{money(budget.spent)}</dd></div>
          {over
            ? <div><dt>Over by</dt><dd className="crit">{money(budget.spent - budget.target)}</dd></div>
            : <div><dt>Remaining</dt><dd>{money(budget.remaining)}</dd></div>}
          {hasPace ? <div><dt>On pace for</dt><dd className={paceTone}>~{money(budget.projected)}</dd></div> : null}
          <div>
            <dt>{msLeft != null ? 'Resets' : 'Window'}</dt>
            <dd>{msLeft != null ? (msLeft > 0 ? 'in ' + dur(msLeft) : 'now') : 'rolling 7 days'}</dd>
          </div>
        </dl>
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

// A month bar is also a shortcut: clicking it (or Enter/Space on it) selects
// that calendar month as the dashboard period, when the payload has it.
function PlanMonths({ months, cost, selectable, current, onPeriod }) {
  const mults = months.map((m) => (m.multiplier != null && isFinite(m.multiplier) ? m.multiplier : cost > 0 ? m.spend / cost : 0));
  const top = Math.max(1.25, ...mults);
  const H = 76; // % of the plot the tallest bar may use; the rest holds its value label
  const be = (1 / top) * H;
  const many = months.length > 4;
  return (
    <div className="pmw">
      <div className="pm" role="group" aria-label="Monthly multiple of the plan cost against the 1× break-even line">
        <div className="pm-be" style={{ bottom: be.toFixed(1) + '%' }}><span>1×</span></div>
        {months.map((m, i) => (
          <Tip key={m.key} content={monthTip(m, mults[i])}>
            <span
              className={cx('pm-col', selectable(m.key) && 'pick', current === m.key && 'on')}
              tabIndex={0}
              role={selectable(m.key) ? 'button' : undefined}
              aria-pressed={selectable(m.key) ? current === m.key : undefined}
              aria-label={`${monthLong(m.key)}${m.partial ? ' so far' : ''}: ${multFmt(mults[i])} the plan cost, ${money(m.spend)}${selectable(m.key) ? '. Select to show this month' : ''}`}
              onClick={selectable(m.key) ? () => onPeriod(m.key) : undefined}
              onKeyDown={selectable(m.key) ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPeriod(m.key); } } : undefined}
            >
              {!many || m.partial || i === months.length - 1 ? <span className="pm-val">{multFmt(mults[i])}</span> : null}
              <span
                className={cx('pm-bar', m.partial && 'partial')}
                style={{ height: Math.max(1.5, (mults[i] / top) * H).toFixed(1) + '%' }}
              />
            </span>
          </Tip>
        ))}
      </div>
      <div className="pm-x" aria-hidden="true">
        {months.map((m) => <span key={m.key} className={current === m.key ? 'on' : undefined}>{monthShort(m.key)}{m.partial ? '*' : ''}</span>)}
      </div>
    </div>
  );
}

// The signed-in Claude account's own plan value (2.7.2): when that account has
// a plan cost (set on its Claude accounts row), the main card follows it — a
// /logout + /login to another account switches the card with it. Without one
// the card shows the plan set here, as before.
function signedInPlan(src) {
  const a = src && src.accounts;
  const pv = src && src.planValue;
  if (!a || !a.enabled || !a.current || !pv || !Array.isArray(pv.accounts)) return null;
  const row = pv.accounts.find((r) => r && r.key === a.current);
  const acct = (a.list || []).find((x) => x && x.key === a.current);
  return row && row.configured && acct ? { row, acct } : null;
}

// Two or more Claude accounts with a plan cost of their own (2.7.4): the card
// shows them together — every configured account's spend over the sum of
// their plan costs, then one line per account. Each account's spend already
// holds Claude Desktop only for the account marked as Desktop's, so the sum
// counts nothing twice. Accounts without a plan cost stay out of both sums.
function multiPlans(src) {
  const a = src && src.accounts;
  const pv = src && src.planValue;
  if (!a || !a.enabled || !pv || !Array.isArray(pv.accounts)) return null;
  const list = a.list || [];
  const rows = [];
  for (const row of pv.accounts) {
    if (!row || !row.configured || !(row.cost > 0)) continue;
    const acct = list.find((x) => x && x.key === row.key);
    if (acct) rows.push({ row, acct, current: row.key === a.current });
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
  return { rows, cost, spend30, multiplier: spend30 / cost, months, desktop: rows.some((r) => r.row.desktop) };
}

function MultiPlanPanel({ multi, plan, onSaved, periodKeys, current, onPeriod, viewOnly }) {
  const [editing, setEditing] = useState(null);
  const { rows, months } = multi;
  const under = multi.multiplier < 1;
  const what = multi.desktop ? 'Claude Code + Claude Desktop' : 'Claude Code';
  return (
    <Panel
      title="Plan value"
      ctx={rows.length + ' Claude accounts'}
      info={`Every Claude account with a plan cost of its own (set under Claude accounts), together: their ${what} usage over the last 30 days, repriced at API list prices, divided by what the plans cost added up. Below, each account on its own. Claude Desktop counts toward the account you marked as the one it signs in with. Accounts with no plan cost are left out.`}
      className="lim-plan"
      bodyClassName="lim-plan-b"
    >
      <div className={cx('plan', !months.length && 'solo', months.length > 4 && 'many')}>
        <div className="plan-l">
          <div className="plan-v">
            {multFmt(multi.multiplier)}
            <small>{under ? 'of your plans’ combined cost' : 'your plans’ combined cost'}</small>
          </div>
          <p className="hint plan-h">
            <b>{money(multi.spend30)}</b> of list-priced {what} usage in 30 days against <b>{moneyTarget(multi.cost)}/mo</b>.
          </p>
        </div>
        {months.length ? (
          <PlanMonths
            months={months}
            cost={multi.cost}
            current={current}
            selectable={(k) => typeof onPeriod === 'function' && periodKeys.has(k)}
            onPeriod={onPeriod}
          />
        ) : null}
      </div>
      <ul className={cx('plan-accts', viewOnly && 'ro')} aria-label="Plan value per Claude account">
        {rows.map(({ row, acct, current: cur }) => (
          <li key={row.key} className={cx('plan-acct', editing === row.key && 'editing')}>
            {editing === row.key ? (
              <AccountPlanEdit acct={acct} row={row} onSaved={onSaved} onCancel={() => setEditing(null)} />
            ) : (
              <>
                <span className="pa-name">
                  <span className="pa-label">{acct.label}</span>
                  {cur ? <Badge tone="accent">Signed in</Badge> : null}
                </span>
                <span className="pa-mult">{multFmt(row.multiplier)}</span>
                <span className="pa-amt hint">{money(row.spend30)} / {moneyTarget(row.cost)}/mo</span>
                {viewOnly ? null : (
                  <Btn size="sm" variant="ghost" icon="edit" aria-label={`Edit plan cost for ${acct.label}`} title="Edit plan cost" onClick={() => setEditing(row.key)} />
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {plan && plan.configured && plan.multiplier != null ? (
        <p className="hint plan-h">
          Everything {BRAND} tracks: {multFmt(plan.multiplier)} against {moneyTarget(plan.cost)}/mo{plan.label ? ` (${plan.label})` : ''}.
        </p>
      ) : null}
    </Panel>
  );
}

function AccountPlanPanel({ active, plan, onSaved, periodKeys, current, onPeriod, viewOnly }) {
  const [editing, setEditing] = useState(false);
  const { row, acct } = active;
  const months = Array.isArray(row.months) ? row.months.filter((m) => m && m.key) : [];
  const under = row.multiplier != null && row.multiplier < 1;
  const what = row.desktop ? 'Claude Code + Claude Desktop' : 'Claude Code';
  return (
    <Panel
      title={'Plan value · ' + acct.label}
      ctx="signed-in account"
      info={`Follows the Claude account signed in to Claude Code: its ${what} usage over the last 30 days, repriced at API list prices, divided by the plan cost set for that account under Claude accounts. Switch accounts and this card switches with them. An account with no plan cost of its own shows the plan set for everything instead.`}
      actions={viewOnly ? null : <Btn size="sm" variant="ghost" icon="edit" aria-label={`Edit plan cost for ${acct.label}`} onClick={() => setEditing(true)}>Edit</Btn>}
      className="lim-plan"
      bodyClassName="lim-plan-b"
    >
      {editing ? (
        <div className="lim-form">
          <AccountPlanEdit acct={acct} row={row} onSaved={onSaved} onCancel={() => setEditing(false)} />
        </div>
      ) : (
        <div className={cx('plan', !months.length && 'solo', months.length > 4 && 'many')}>
          <div className="plan-l">
            <div className="plan-v">
              {multFmt(row.multiplier)}
              <small>{under ? 'of this plan’s cost' : 'this plan’s cost'}</small>
            </div>
            <p className="hint plan-h">
              <b>{money(row.spend30)}</b> of list-priced {what} usage in 30 days against <b>{moneyTarget(row.cost)}/mo</b>.
            </p>
            {plan && plan.configured && plan.multiplier != null ? (
              <p className="hint plan-h">
                Everything {BRAND} tracks: {multFmt(plan.multiplier)} against {moneyTarget(plan.cost)}/mo{plan.label ? ` (${plan.label})` : ''}.
              </p>
            ) : null}
          </div>
          {months.length ? (
            <PlanMonths
              months={months}
              cost={row.cost}
              current={current}
              selectable={(k) => typeof onPeriod === 'function' && periodKeys.has(k)}
              onPeriod={onPeriod}
            />
          ) : null}
        </div>
      )}
    </Panel>
  );
}

function PlanPanel({ plan, active, multi, onSaved, periodKeys, current, onPeriod, viewOnly }) {
  if (multi) return <MultiPlanPanel multi={multi} plan={plan} onSaved={onSaved} periodKeys={periodKeys} current={current} onPeriod={onPeriod} viewOnly={viewOnly} />;
  if (active) return <AccountPlanPanel active={active} plan={plan} onSaved={onSaved} periodKeys={periodKeys} current={current} onPeriod={onPeriod} viewOnly={viewOnly} />;
  return <GlobalPlanPanel plan={plan} onSaved={onSaved} periodKeys={periodKeys} current={current} onPeriod={onPeriod} viewOnly={viewOnly} />;
}

function GlobalPlanPanel({ plan, onSaved, periodKeys, current, onPeriod, viewOnly }) {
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
      <Panel title="Plan value" info={PLAN_INFO} className="lim-plan">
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
      actions={viewOnly ? null : <Btn ref={btn} size="sm" variant="ghost" icon="edit" aria-label="Edit plan cost" onClick={open}>Edit</Btn>}
      className="lim-plan"
      bodyClassName="lim-plan-b"
    >
      <div className={cx('plan', !months.length && 'solo', months.length > 4 && 'many')}>
        <div className="plan-l">
          <div className="plan-v">
            {multFmt(plan.multiplier)}
            <small>{under ? 'of your plan’s cost' : 'your plan’s cost'}</small>
          </div>
          <p className="hint plan-h">
            <b>{money(plan.spend30)}</b> of list-priced usage in 30 days against <b>{moneyTarget(plan.cost)}/mo</b>.
          </p>
          {plan.fastCredits30 > 0 ? (
            // Claude fast mode: in the spend above, but paid from usage credits, not the plan.
            <p className="hint plan-h">
              Includes <b>{money(plan.fastCredits30)}</b> of Claude fast mode, which a Claude subscription pays from usage credits, not the plan.
            </p>
          ) : null}
        </div>
        {months.length ? (
          <PlanMonths
            months={months}
            cost={plan.cost}
            current={current}
            selectable={(k) => typeof onPeriod === 'function' && periodKeys.has(k)}
            onPeriod={onPeriod}
          />
        ) : null}
      </div>
    </Panel>
  );
}

// ---- section ------------------------------------------------------------------------
export default function Limits({ id, data, period, thresholds, srcFilter, onPeriod, viewOnly, phone }) {
  const [fresh, refresh] = useFreshAfterSave(data, srcFilter);
  const src = fresh || data;
  const th = thresholds && thresholds.length ? thresholds : [80, 95];
  const filtered = !!(srcFilter && srcFilter.length);
  async function recheck() {
    await postJson('/api/meters/recheck');
    try { await refresh(); } catch (_) { /* the next poll brings it */ }
  }
  // View-only (a paired phone) hides an unset budget / plan (both are only a
  // form), so with neither configured the side column would be an empty box:
  // drop it and let Account limits take the row.
  const active = signedInPlan(src);
  const multi = multiPlans(src);
  const side = !viewOnly || !!src.budget || !!(src.planValue && src.planValue.configured) || !!active || !!multi;
  return (
    <Section
      id={id}
      title="Limits & budget"
      meta={filtered ? 'meters and plan value are account-level · the budget follows the source filter' : 'account-level · not affected by the source filter'}
    >
      <AccountLimits
        className={side ? 'c-8' : 'c-12'}
        meters={src.meters}
        accountLabel={signedInLabel(src)}
        codexMeters={src.codexMeters}
        codexUsage={src.codexUsage}
        thresholds={th}
        onRecheck={viewOnly || phone ? null : recheck}
        viewOnly={viewOnly || phone}
        statuslineCmd={launchInfo(data).cmd + ' --statusline-setup'}
        hasStatusline={(data.integrations || []).some((i) => i.kind === 'statusline')}
      />
      {side ? <div className="c-4 lg-12 stack lim-side">
        <BudgetPanel budget={src.budget || null} filtered={filtered} onSaved={refresh} viewOnly={viewOnly} />
        <PlanPanel
          plan={src.planValue}
          active={active}
          multi={multi}
          onSaved={refresh}
          periodKeys={new Set((data.periods || []).map((p) => p.key))}
          current={period ? period.key : null}
          onPeriod={onPeriod}
          viewOnly={viewOnly}
        />
      </div> : null}
      <ClaudeAccounts className="c-12" data={src} thresholds={th} viewOnly={viewOnly} onSaved={refresh} />
    </Section>
  );
}
