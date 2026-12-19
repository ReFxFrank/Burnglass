// =============================================================================
// accounts.jsx — Claude accounts (2.7.0). Several Claude logins taking turns in
// one Claude Code folder (/logout + /login): the server keeps a timeline of
// which one was signed in (payload.accounts) and splits Claude Code spend by
// it (period.byAccount / totals.byAccount). Nothing here shows unless at least
// two accounts were seen.
//
//   <ClaudeAccounts data thresholds viewOnly onSaved />  Limits: every account,
//     the signed-in one live (its limits are the Account limits panel), the
//     others as their last good reading; inline label edit + forget; per-account
//     plan value (planValue.accounts[]: its plan cost vs its Claude Code share,
//     plus Claude Desktop for the account the user says Desktop signs in with —
//     POST /api/accounts/plan {key, amount?, currency?, desktop?}).
//   <AccountSplit period accounts />                      Breakdown: "By account".
//   accountName(accounts, key) / signedInLabel(data)
// Colour only from tokens; styles in sections/Limits.css (ClaudeAccounts,
// AccountPlanEdit, under .sec-limits) + Breakdown.css (AccountSplit: a bleed
// .tbl like the Models table).
// =============================================================================
import { useState } from 'react';
import { MeterCell } from './meters.jsx';
import { Icon } from './icons.jsx';
import { Badge, Btn, InputGroup, MBar, Panel, Switch, cx } from './ui.jsx';
import { BRAND, ago, amountText, curPrefix, displayCurrency, money, moneyTarget, multFmt, num, parseAmount, postJson, tokens } from './lib.js';

// What each Claude plan costs on the web per month — only a placeholder for
// the input, never stored or assumed.
const PLAN_HINT = { pro: '20', max: '100', ultra: '200' };
// Claude Code's plan word (organizationType / subscriptionType) for display:
// "max" → "Max", "claude_max" → "Max", "team" → "Team".
export function planName(p) {
  const s = String(p || '').replace(/^claude[_-]?/i, '').replace(/[_-]+/g, ' ').trim();
  return s ? s.replace(/\b\w/g, (c) => c.toUpperCase()) : '';
}

// The plan's name beside an account, unless its label already says it.
export function planTag(acct) {
  const p = planName(acct && acct.plan);
  return p && p.toLowerCase() !== String(acct.label || '').trim().toLowerCase() ? p : '';
}

function planRowFor(data, key) {
  const list = data && data.planValue && Array.isArray(data.planValue.accounts) ? data.planValue.accounts : null;
  return list ? list.find((r) => r && r.key === key) || null : null;
}
function desktopSpend30(data) {
  const p = data && Array.isArray(data.periods) ? data.periods.find((x) => x.key === 'last30') : null;
  return p && p.byAccount && p.byAccount._desktop ? p.byAccount._desktop.cost : 0;
}

export function AccountPlanEdit({ acct, row, onSaved, onCancel }) {
  const [amount, setAmount] = useState(row && row.cost ? amountText(row.cost, row.amount, row.currency) : '');
  const [desktop, setDesktop] = useState(!!(row ? row.desktop : acct.desktop));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const valid = parseAmount(amount) > 0;
  async function save(clear) {
    const amt = clear ? 0 : parseAmount(amount);
    if (!clear && !(amt > 0)) return;
    setBusy(true); setErr(null);
    try {
      await postJson('/api/accounts/plan', { key: acct.key, amount: amt, currency: displayCurrency().code, desktop: clear ? false : desktop });
      try { await onSaved(); } catch (_) { /* next poll */ }
      onCancel();
    } catch (x) { setErr(x && x.message ? x.message : String(x)); }
    setBusy(false);
  }
  return (
    <div className="acc-plan-edit" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}>
      <InputGroup
        prefix={curPrefix().trim()}
        suffix="/mo"
        className="acc-plan-amt"
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder={PLAN_HINT[String(acct.plan || '').toLowerCase()] || '200'}
        aria-label={`Plan cost per month for ${acct.label} in ${displayCurrency().code}`}
        value={amount}
        autoFocus
        readOnly={busy}
        onChange={(e) => setAmount(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(false); } }}
      />
      <label className="acc-plan-desk">
        <Switch checked={desktop} onChange={setDesktop} disabled={busy} label="Count Claude Desktop usage with no recorded account here" />
        <span>Count Claude Desktop usage with no recorded account here</span>
      </label>
      <Btn size="sm" variant="primary" disabled={busy || !valid} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save'}</Btn>
      {row && row.configured ? <Btn size="sm" variant="ghost" disabled={busy} onClick={() => save(true)}>Clear</Btn> : null}
      <Btn size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Btn>
      {err ? <span className="acc-err" role="alert">{err}</span> : null}
    </div>
  );
}

// What an account's plan value counts: Claude Desktop too once its sessions
// recorded this account, or when the user points the unrecorded part here.
export const planCovers = (row) => (row && (row.desktop || row.desktopSeen) ? 'Claude Code + Claude Desktop' : 'Claude Code');

// One account's plan value: its own plan cost against what it ran in 30 days.
// The plan line is text only; its Plan / Set plan cost button sits in the
// row's head beside Label and Forget, so every row keeps one rhythm.
function AccountPlan({ acct, row, viewOnly, onSaved, editing, setEditing }) {
  if (!row) return null; // a server without planValue.accounts
  if (editing) return <AccountPlanEdit acct={acct} row={row} onSaved={onSaved} onCancel={() => setEditing(false)} />;
  const cur = Array.isArray(row.months) ? row.months.find((m) => m && m.partial) : null;
  const what = planCovers(row);
  if (!row.configured) {
    if (viewOnly) return null;
    return (
      <div className="acc-plan">
        <span className="hint">
          {row.spend30 > 0 ? <><b>{money(row.spend30)}</b> of list-priced {what} usage in 30 days. </> : null}
          Set what this account’s plan costs to see its own plan value.
        </span>
      </div>
    );
  }
  const under = row.multiplier != null && row.multiplier < 1;
  return (
    <div className="acc-plan">
      <span className="acc-plan-v fig fig-row" title={under ? 'of its plan’s cost' : 'its plan’s cost'}>{multFmt(row.multiplier)}</span>
      <span className="hint">
        plan value · <b>{money(row.spend30)}</b> of list-priced {what} usage in 30 days against <b>{moneyTarget(row.cost)}/mo</b>
        {cur && cur.multiplier != null ? <> · this month so far {multFmt(cur.multiplier)}</> : null}
      </span>
    </div>
  );
}

const SPECIAL = {
  _u: 'Unattributed',
  _desktop: 'Claude Desktop',
  _other: 'Other models via Claude Code',
  _cloud: 'Claude via a cloud provider',
};
const SPECIAL_TIP = {
  _u: `Before ${BRAND} first saw which account was signed in, or while it was not running and the account changed — never guessed.`,
  _desktop: 'Claude Desktop and Cowork sessions that recorded no account. Sessions that did record one count under it.',
  _other: 'Another vendor’s model run through Claude Code (an Anthropic-compatible endpoint) — no Claude login involved.',
  _cloud: 'A Claude model logged under an Amazon Bedrock, Google Vertex AI or Microsoft Foundry id — billed by that cloud, not by a Claude login. Cloud or API-key runs logged under the plain model name can’t be told apart and stay with the signed-in account.',
};

export function multiAccount(data) {
  const a = data && data.accounts;
  return !!(a && a.enabled && Array.isArray(a.list) && a.list.length >= 2);
}
export function accountName(accounts, key) {
  if (Object.prototype.hasOwnProperty.call(SPECIAL, key)) return SPECIAL[key];
  const a = accounts && Array.isArray(accounts.list) ? accounts.list.find((x) => x.key === key) : null;
  return a ? String(a.label || a.defaultLabel || 'Account') : 'Removed account';
}
// The signed-in account's label for the top bar / limits header (≥ 2 accounts).
export function signedInLabel(data) {
  if (!multiAccount(data)) return null;
  const cur = data.accounts.list.find((a) => a.current);
  return cur ? String(cur.label) : null;
}

// The account in use now: Claude Desktop's while its sessions are the newest,
// else Claude Code's login (the only one whose limits can be read).
export function activeKey(accounts) {
  return (accounts && (accounts.active || accounts.current)) || null;
}
export function activeLabel(data) {
  if (!multiAccount(data)) return null;
  const a = data.accounts.list.find((x) => x.key === activeKey(data.accounts));
  return a ? String(a.label) : null;
}
// Sign-in badges. The two apps sign in separately, so when they are on
// different accounts each badge says which app it is about.
export function SignInBadges({ accounts, k }) {
  if (!accounts || !k) return null;
  const desk = accounts.desktopCurrent, cur = accounts.current;
  const apart = !!desk && desk !== cur;
  const tone = k === activeKey(accounts) ? 'good' : undefined;
  return (
    <>
      {k === cur ? <Badge tone={tone} className="acc-badge">{apart ? 'Claude Code' : 'Signed in'}</Badge> : null}
      {apart && k === desk ? <Badge tone={tone} className="acc-badge" title="The account Claude Desktop’s newest session runs with">Claude Desktop</Badge> : null}
    </>
  );
}

function LabelEdit({ acct, onSaved, onCancel }) {
  const [text, setText] = useState(acct.labelSet ? acct.label : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  async function save(e) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await postJson('/api/accounts/label', { key: acct.key, label: text }); await onSaved(); onCancel(); }
    catch (x) { setErr(x && x.message ? x.message : String(x)); }
    setBusy(false);
  }
  return (
    <form className="acc-edit" onSubmit={save}>
      <input
        className="input"
        value={text}
        maxLength={32}
        placeholder={acct.defaultLabel}
        aria-label="Account label"
        autoFocus
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
      />
      <Btn size="sm" variant="primary" type="submit" disabled={busy}>Save</Btn>
      <Btn size="sm" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Btn>
      {err ? <span className="acc-err">{err}</span> : null}
    </form>
  );
}

function AccountRow({ acct, accounts, index, thresholds, viewOnly, onSaved, metersOn, planRow }) {
  const [editing, setEditing] = useState(false);
  const [planEditing, setPlanEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  async function forget() {
    if (!window.confirm(`Forget “${acct.label}”: its saved limits reading, label, name and plan cost? It will show as “Account ${index + 1}” until it is signed in again; its share of past spend stays.`)) return;
    setBusy(true);
    try { await postJson('/api/accounts/forget', { key: acct.key }); await onSaved(); } catch (_) { /* next poll */ }
    setBusy(false);
  }
  const m = acct.meters;
  const rows = !acct.current && m && Array.isArray(m.buckets) ? m.buckets : [];
  // One muted meta line, one separator style: plan · email · when seen.
  const sub = [];
  if (planTag(acct)) sub.push(planTag(acct));
  if (acct.email && acct.email !== acct.label) sub.push(acct.email);
  if (!acct.name && !acct.email && !acct.org) sub.push('name unknown until it signs in to Claude Code');
  const onDesk = !acct.current && !!acct.desktopCurrent;
  if (onDesk) sub.push('signed in to Claude Desktop');
  else if (!acct.current) sub.push((acct.lastSeen ? `last seen ${ago(acct.lastSeen)}` : 'not seen yet') + ' · not signed in');
  const initial = String(acct.label || '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <div className={cx('acc-row', acct.key === activeKey(accounts) && 'current')}>
      <div className="acc-head">
        <span className="acc-av" aria-hidden="true">{initial}</span>
        {editing ? (
          <LabelEdit acct={acct} onSaved={onSaved} onCancel={() => setEditing(false)} />
        ) : (
          <>
            <div className="acc-id">
              <div className="acc-l1">
                <b className="acc-name">{acct.label}</b>
                <SignInBadges accounts={accounts} k={acct.key} />
                {acct.desktop && !accounts.desktopCurrent ? <Badge className="acc-badge" title="Claude Desktop’s spend counts toward this account’s plan value">+ Claude Desktop</Badge> : null}
              </div>
              {sub.length ? <span className="acc-sub">{sub.join(' · ')}</span> : null}
            </div>
            {viewOnly ? null : (
              <div className="acc-acts">
                {planRow && !planEditing ? (
                  <Btn size="sm" variant="ghost" icon="edit" aria-label={`${planRow.configured ? 'Edit' : 'Set'} plan cost for ${acct.label}`}
                    onClick={() => setPlanEditing(true)} disabled={busy}>{planRow.configured ? 'Plan' : 'Set plan cost'}</Btn>
                ) : null}
                <Btn size="sm" variant="ghost" icon="edit" onClick={() => setEditing(true)} disabled={busy}>Label</Btn>
                <Btn size="sm" variant="ghost" onClick={forget} disabled={busy}>Forget</Btn>
              </div>
            )}
          </>
        )}
      </div>
      <AccountPlan acct={acct} row={planRow} viewOnly={viewOnly} onSaved={onSaved} editing={planEditing} setEditing={setPlanEditing} />
      {acct.current ? (
        <p className="hint acc-note">Live — its limits are in Account limits{metersOn ? '' : ' once Account meters are on'}.</p>
      ) : !metersOn ? null : rows.length ? (
        <>
          <p className="hint acc-note">
            Last good reading from {ago(m.fetchedAt)}. {onDesk ? <DesktopLimitsHint /> : 'These refresh when you switch back to this account in Claude Code.'}
            {m.noFiveHour ? ' No 5-hour limit on this account.' : ''}
          </p>
          <div className="mgrid-wrap">
            <div className="mgrid" style={{ '--mc-cols': Math.min(4, Math.max(1, rows.length)), '--mc-cols-sm': Math.min(2, rows.length) }}>
              {rows.map((b) => <MeterCell key={b.key} b={b} provider="claude" thresholds={thresholds} staleText="window reset since this reading" />)}
            </div>
          </div>
        </>
      ) : onDesk ? (
        <p className="hint acc-note">No saved limits reading yet. <DesktopLimitsHint /></p>
      ) : (
        <p className="hint acc-note">No saved limits reading yet — {BRAND} reads it the next time this account is signed in to Claude Code.</p>
      )}
    </div>
  );
}

function DesktopLimitsHint() {
  return <>{BRAND} can read limits only for Claude Code’s own login, not Claude Desktop’s. To see them live, run <code>claude auth login</code> in a terminal and sign in with this account.</>;
}

export function ClaudeAccounts({ data, thresholds, viewOnly, onSaved, className }) {
  if (!multiAccount(data)) return null;
  const a = data.accounts;
  const metersOn = !!(data.meters && data.meters.enabled);
  const since = a.timelineSince ? ` since ${new Date(a.timelineSince).toLocaleDateString()}` : '';
  const anyPlan = a.list.some((x) => x.planCost);
  const deskOrphan = a.desktopAccount ? 0 : desktopSpend30(data);
  return (
    <Panel
      title="Claude accounts"
      className={cx('lim-accounts', className)}
      ctx={`${a.list.length} accounts on this machine`}
      info={`${BRAND} notices which Claude account is signed in to Claude Code (read-only, from Claude Code’s own files) and splits Claude Code spend by it from then on${since}; earlier usage is Unattributed. Give each account its plan cost to see its own plan value. Claude Desktop signs in on its own: its sessions record their account, so its spend counts toward that account (one used only there is listed too, without a name), and a switch there shows up with its next session or message. The tray, strip, status line and alerts follow Claude Code’s login. Another account’s limits are its last good reading and refresh when you switch back.`}
      flush
    >
      {a.pending ? (
        <div className="lim-note warn">
          <Icon name="alert" size={14} />
          <span className="ln-t">Claude Code’s account file names another account than the login in use (the Claude desktop app can do this). {BRAND} keeps the signed-in one until the login itself changes.</span>
        </div>
      ) : null}
      {deskOrphan > 0 && anyPlan && !viewOnly ? (
        <div className="lim-note">
          <Icon name="info" size={14} />
          <span className="ln-t">
            {money(deskOrphan)} of Claude Desktop usage in 30 days counts toward no account’s plan value: those sessions recorded no account {BRAND} knows.
            Turn on “Count Claude Desktop usage with no recorded account here” in an account’s plan settings to count it there.
          </span>
        </div>
      ) : null}
      <div className="acc-lw"><div className="acc-list">
      {a.list.map((acct, i) => (
        <AccountRow key={acct.key} acct={acct} accounts={a} index={i} thresholds={thresholds} viewOnly={viewOnly} onSaved={onSaved} metersOn={metersOn} planRow={planRowFor(data, acct.key)} />
      ))}
      </div></div>
    </Panel>
  );
}

// ---- Breakdown: By account ------------------------------------------------------------
// Moves the `_desktop` row into account `key` (a copy; the payload is untouched).
export function foldDesktop(split, key) {
  if (!key || !split || !split._desktop) return split;
  const out = { ...split };
  const d = out._desktop; delete out._desktop;
  const a = out[key] || { cost: 0, tokens: 0, messages: 0 };
  out[key] = { ...a, cost: (a.cost || 0) + (d.cost || 0), tokens: (a.tokens || 0) + (d.tokens || 0), messages: (a.messages || 0) + (d.messages || 0) };
  return out;
}

export function AccountSplit({ period, accounts }) {
  const raw = period && period.byAccount;
  if (!raw) return null;
  // Claude Desktop usage with no recorded account stays apart (`_desktop`).
  // When the user has picked an account for it
  // (accounts.desktopAccount — the same choice the plan value already counts),
  // that spend IS that account's: fold it into its row here too, display only.
  const dk = accounts && typeof accounts.desktopAccount === 'string' &&
    Array.isArray(accounts.list) && accounts.list.some((x) => x.key === accounts.desktopAccount)
    ? accounts.desktopAccount : null;
  const split = foldDesktop(raw, dk);
  const folded = !!(dk && raw._desktop && (raw._desktop.cost > 0 || raw._desktop.messages > 0));
  const desktopApart = !dk && raw._desktop && (raw._desktop.cost > 0 || raw._desktop.messages > 0);
  const order = (accounts && Array.isArray(accounts.list) ? accounts.list.map((x) => x.key) : []);
  const keys = Object.keys(split).filter((k) => split[k] && (split[k].messages > 0 || split[k].cost > 0));
  keys.sort((x, y) => {
    const sx = x.startsWith('_') ? 1 : 0, sy = y.startsWith('_') ? 1 : 0;
    if (sx !== sy) return sx - sy;
    const ix = order.indexOf(x), iy = order.indexOf(y);
    return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || split[y].cost - split[x].cost;
  });
  const total = keys.reduce((s, k) => s + split[k].cost, 0);
  const max = keys.length ? Math.max(...keys.map((k) => split[k].cost)) : 0;
  if (!keys.length) return <p className="hint">No Claude Code activity in this window.</p>;
  return (
    <>
      <div className="bd-cq">
       <div className="bd-acct-grid">
        <div className="bd-tq">
        <div className="tbl bleed tbl-acct" role="table" aria-label="Claude Code spend by account">
          <div className="tr th" role="row">
            <span role="columnheader">Account</span>
            <span role="columnheader">Spend</span>
            <span role="columnheader" className="r">Share</span>
            <span role="columnheader" className="r c-tok">Tokens</span>
            <span role="columnheader" className="r c-msg">Msgs</span>
          </div>
          {keys.map((k) => {
            const r = split[k];
            const special = k.startsWith('_');
            return (
              <div className="tr" role="row" key={k}>
                <span className="cell-name" role="cell" title={special ? SPECIAL_TIP[k] : undefined}>
                  <span className={cx('t', special && 'italic')}>{accountName(accounts, k)}</span>
                  <SignInBadges accounts={accounts} k={k} />
                  {folded && k === dk ? <span className="muted acc-incl">incl. Claude Desktop</span> : null}
                </span>
                <span className="barcell" role="cell">
                  <MBar value={r.cost} max={max} />
                  <span className="v">{money(r.cost)}</span>
                </span>
                <span className="r muted" role="cell">{total > 0 ? ((r.cost / total) * 100).toFixed(r.cost / total < 0.01 ? 2 : 1) + '%' : '0%'}</span>
                <span className="r muted c-tok" role="cell">{tokens(r.tokens)}</span>
                <span className="r muted c-msg" role="cell">{num(r.messages)}</span>
              </div>
            );
          })}
        </div>
        </div>
        <div className="bd-acct-side" role="img" aria-label="Share of Claude Code spend by account">
          <div className="sublab">Share of Claude Code spend<span className="tn">{money(total)}</span></div>
          <div className="bd-asbar">
            {keys.map((k, i) => (
              <i key={k} style={{ flexGrow: Math.max(split[k].cost, 0.0001), backgroundColor: `var(--s${(i % 6) + 1})` }} />
            ))}
          </div>
          <div className="bd-ascards">
            {keys.map((k, i) => {
              const r = split[k];
              const special = k.startsWith('_');
              return (
                <div className="bd-asc" key={k}>
                  <span className="bd-asn"><i style={{ backgroundColor: `var(--s${(i % 6) + 1})` }} /><span className={cx('t', special && 'italic')}>{accountName(accounts, k)}</span></span>
                  <span className="bd-asv">{money(r.cost)}</span>
                  <span className="bd-asm">{total > 0 ? ((r.cost / total) * 100).toFixed(r.cost / total < 0.01 ? 2 : 1) + '%' : '0%'} · {tokens(r.tokens)} tok · {num(r.messages)} msgs</span>
                </div>
              );
            })}
          </div>
        </div>
       </div>
      </div>
      <p className="hint bd-cov">
        Adds up to this period’s {money(total)} of Claude Code spend. {BRAND} learns the split from the moment it first sees an account
        signed in; earlier usage stays Unattributed.
        {folded ? <> Claude Desktop usage with no recorded account counts under {accountName(accounts, dk)}, as you set it.</> : null}
        {desktopApart ? <> The Claude Desktop row is usage with no recorded account: pick an account for it (the Desktop switch in its plan settings under Limits).</> : null}
      </p>
    </>
  );
}
