// =============================================================================
// sections/System.jsx — "System": server facts + actions, appearance,
// integrations (real switches), Discord images, log tail.
// Styles: ./System.css, scoped .sec-system.
//
// PROPS (SectionProps — built in App.jsx):
//   id          'system' — root <Section id={id} title="System"> (update pills link to #system)
//   data        reads version, serverStartTs, generatedAt, pid, memory{rss,heapUsed},
//               daemon, packaged, update{status,latest,checkedAt,installSupported,releasesUrl,error},
//               history{enabled,archivedDays}, meters{enabled,status,fetchedAt},
//               discord{enabled,status,error,images{…6 slots}}, agentState,
//               meshy{enabled,hasKey,status,fetchedAt}, tray/strip/startup{supported,enabled[,path]},
//               anthropicApi{supported,reason?,enabled,hasKey,keyLooksAdmin,status,fetchedAt,
//                 billedThrough,estimatedFrom,error,estimateError,excluded{…},includeClaudeCode},
//               currency{code,rate,prefix,digits,source,asOf,status,requested,supported[],ecb?,typedRate?},
//               phone{supported,reason?,enabled,status,port,error,lastSeen,addresses[],codeId?}
//   gfx        { mode, lite, set } → Graphics <Seg>
//   theme       { pref, effective, set } → Theme <Seg>
//   notify      { permission, request } → "Desktop alerts" row
//   thresholds  the alert thresholds (Desktop alerts copy)
//   onStopped   → <StopButton> (two-click confirm, POST /api/shutdown)
//
// ENDPOINTS (all through lib.postJson → X-Pulse: 1), unchanged from the
// pre-redesign server panel: /api/update/check, /api/update/install (then poll GET
// /api/health until the version changes → reload), /api/meters/enable|disable,
// /api/discord/enable|disable, /api/discord/images (JSON body, ONLY the edited
// slots), /api/discord/festive (JSON {enabled}: the Holiday art switch), /api/meshy/enable|disable (+ key in the BODY via MeshyKeyForm),
// /api/anthropic-api/enable|disable + /api/anthropic-api/key (Admin key in the BODY, MeshyKeyForm),
// /api/tray/…, /api/strip/…, /api/startup/enable|disable,
// /api/currency/set?code[&rate] (then lib.requestRefresh → a fresh payload),
// /api/phone/enable|disable|pairing|reset (replies carry phone{…} + pairing
// {code,codeId,urls[]} — the code is never in the payload), /api/shutdown. Logs: lib.useLogs → GET /api/logs every 10 s.
// =============================================================================
import { useEffect, useId, useRef, useState } from 'react';
import { Section, Panel, Btn, Badge, Switch, Seg, Field, Input, InfoTip, StopButton, cx } from '../ui.jsx';
import { Icon } from '../icons.jsx';
import {
  BRAND, FORMER_BRAND, FORMER_BRANDS, STRIP_EXE_NAME, exeName, launchInfo, homePath, BP, ago, clockTime, dur, hm, postJson, useLogs, useMedia,
  setDisplayCurrency, requestRefresh,
  providerWord, money, formatReset, apiExcluded,
} from '../lib.js';
import { integrationRows } from '../notices.js';
import { MeshyKeyForm } from './Meshy.jsx';
import { PhonePairing } from '../phone.jsx';
import './System.css';

// ---- small helpers ---------------------------------------------------------------
const MB = (bytes) => Math.round((bytes || 0) / 1048576);
// "C:\\Users\\x\\…\\pulse.exe" / "/home/x/pulse-linux" → the file name.
const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

// A status word under a toggle's title: tone good | warn | crit | idle | off.
// Class sys-stat, not stat: the foundation's global .stat is the Stat figure block.
function Stat({ tone = 'off', title, children }) {
  return <span className={cx('sys-stat', tone)} title={title}>{children}</span>;
}

// Server replies land before the next 10 s poll: hold the value we just set
// until the payload agrees (or 25 s pass), so a switch never snaps back.
function useOverrides() {
  const [ov, setOv] = useState({});
  const set = (key, value) => setOv((cur) => ({ ...cur, [key]: { value, until: Date.now() + 25000 } }));
  const get = (key, actual) => {
    const o = ov[key];
    return o && Date.now() < o.until && o.value !== actual ? o.value : actual;
  };
  const settle = (key, actual) => {
    const o = ov[key];
    if (o && (o.value === actual || Date.now() >= o.until)) {
      setOv((cur) => { const n = { ...cur }; delete n[key]; return n; });
    }
  };
  return { get, set, settle, ov };
}

const agentWord = (a) => (a ? providerWord(a.provider) + ' is ' + (a.state === 'waiting' ? 'waiting on you' : a.state) : null);

// =============================================================================
// Currency (Appearance): what money is SHOWN in. Costs stay US dollars in the
// payload; the server converts with the ECB's daily reference rates (fetched
// only while a non-USD currency is in use) or a rate the user types.
// =============================================================================
const OTHER = '__other';
function currencyName(code) {
  try { return new Intl.DisplayNames(['en'], { type: 'currency' }).of(code) || code; } catch (_) { return code; }
}
function rateText(r) {
  if (!(r > 0)) return '';
  return r >= 100 ? r.toFixed(2) : r >= 1 ? r.toFixed(4) : r.toPrecision(4);
}
function CurrencySetting({ currency }) {
  const cur = currency || null;
  const supported = (cur && Array.isArray(cur.supported) && cur.supported.length ? cur.supported : ['USD']);
  const requested = (cur && cur.requested) || 'USD';
  const listed = supported.includes(requested);
  const typed = cur && cur.typedRate > 0 ? cur.typedRate : null;
  const [pick, setPick] = useState(null);      // a select choice not saved yet (OTHER, or a code while saving)
  const [code, setCode] = useState('');        // "Other" code
  const [fixed, setFixed] = useState(null);    // null = follow the payload (typed rate on/off)
  const [rate, setRate] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const selId = useId(), rateId = useId(), codeId = useId();
  if (!cur) return null; // an older server: nothing to set

  const selected = pick || (listed ? requested : OTHER);
  const other = selected === OTHER;
  const otherCode = other ? (pick === OTHER ? code : requested).toUpperCase() : '';
  const useFixed = other || (fixed != null ? fixed : !!typed);
  const target = other ? otherCode : selected;

  async function apply(nextCode, nextRate) {
    setBusy(true); setMsg(null);
    try {
      const r = await postJson('/api/currency/set?code=' + encodeURIComponent(nextCode)
        + (nextRate != null ? '&rate=' + encodeURIComponent(nextRate) : ''));
      if (r.currency) setDisplayCurrency(r.currency);
      requestRefresh();
      setPick(null); setFixed(null); setRate(''); setCode('');
      if (r.currency && r.currency.status !== 'ok') {
        setMsg({ bad: true, text: r.currency.status === 'pending' ? 'Fetching exchange rates…' : 'No exchange rate yet — amounts stay in US dollars for now.' });
      }
    } catch (e) {
      setMsg({ bad: true, text: 'Couldn’t change the currency: ' + e.message });
    }
    setBusy(false);
  }
  function onSelect(v) {
    setMsg(null);
    if (v === OTHER) { setPick(OTHER); setCode(''); setRate(''); return; }
    setPick(v);
    apply(v, null); // a listed currency switches at once, on the ECB rates
  }
  const rateNum = Number(String(rate).replace(',', '.'));
  const rateOk = rateNum > 0 && rateNum <= 1e7 && (!other || /^[A-Za-z]{3}$/.test(otherCode));
  const current = cur.code !== 'USD'
    ? (cur.source === 'manual'
      ? `Fixed rate: 1 USD = ${rateText(cur.rate)} ${cur.code}`
      : `1 USD = ${rateText(cur.rate)} ${cur.code} · ECB reference rate${cur.asOf ? ' of ' + cur.asOf : ''}`)
    : requested !== 'USD'
      ? (cur.status === 'pending' ? `Fetching exchange rates for ${requested}…` : `No rate for ${requested} yet — showing US dollars`
        + (cur.ecb && cur.ecb.error ? ` (${cur.ecb.error})` : ''))
      : null;

  return (
    <div className="setting cur-set">
      <label className="setting-l" htmlFor={selId}>Currency</label>
      <select
        id={selId}
        className="input cur-sel"
        value={selected}
        disabled={busy}
        onChange={(e) => onSelect(e.target.value)}
      >
        {supported.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
        <option value={OTHER}>Other currency (type its rate)…</option>
      </select>
      {selected !== 'USD' ? (
        <>
          {!other ? (
            <label className="cur-fixed">
              <input
                type="checkbox"
                checked={useFixed}
                disabled={busy}
                onChange={(e) => {
                  setMsg(null);
                  if (!e.target.checked && typed) { apply(target, null); return; } // back to the ECB rates
                  setFixed(e.target.checked);
                  setRate(e.target.checked && typed ? rateText(typed) : e.target.checked ? rateText(cur.rate) : '');
                }}
              />
              <span>Use a fixed rate instead of the ECB’s daily rate</span>
            </label>
          ) : null}
          {useFixed ? (
            <div className="cur-rate">
              {other ? (
                <input
                  id={codeId}
                  className="input mono cur-code"
                  type="text"
                  maxLength={3}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="ARS"
                  aria-label="Currency code (ISO 4217)"
                  value={pick === OTHER ? code : requested}
                  disabled={busy}
                  onChange={(e) => { setPick(OTHER); setCode(e.target.value.replace(/[^A-Za-z]/g, '').toUpperCase()); }}
                />
              ) : null}
              <label htmlFor={rateId} className="cur-eq">1 USD =</label>
              <input
                id={rateId}
                className="input mono cur-num"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={typed ? rateText(typed) : '0.92'}
                aria-label={'Units of ' + (target || 'the currency') + ' per US dollar'}
                value={rate}
                disabled={busy}
                onChange={(e) => setRate(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && rateOk && !busy) apply(target, rateNum); }}
              />
              <span className="cur-eq">{target || '???'}</span>
              <Btn size="sm" variant="primary" disabled={busy || !rateOk} onClick={() => apply(target, rateNum)}>{busy ? 'Saving…' : 'Save'}</Btn>
            </div>
          ) : null}
        </>
      ) : null}
      <span className={cx('hint', msg && msg.bad && 'cur-bad')} role="status" aria-live="polite">
        {msg ? msg.text : current ? current + '. ' : ''}
        {msg ? null : <>Costs are computed in US dollars at list prices and converted for display — exports stay in USD.
          {selected !== 'USD' && !useFixed ? ' Rates are the European Central Bank’s, downloaded about once a day while a non-USD currency is in use (nothing about you is sent).' : ''}</>}
      </span>
    </div>
  );
}

// =============================================================================
// Server column: facts, actions, restart hint, appearance
// =============================================================================
// Update check / one-click install — shared by the PC's Server column and an
// edit-enabled phone (PhoneSettings).
export function useUpdater(data) {
  const [busy, setBusy] = useState(null); // 'check' | 'install'
  const [note, setNote] = useState(null); // { text, tone }
  const upd = data.update || {};
  const available = upd.status === 'available' && upd.latest;

  const updText =
    upd.status === 'checking' ? 'checking…'
      : upd.status === 'available' ? (upd.checkedAt ? `checked ${hm(upd.checkedAt)} · GitHub releases` : 'GitHub releases')
        : upd.status === 'uptodate' ? `up to date${upd.checkedAt ? ' · checked ' + hm(upd.checkedAt) : ''}`
          : upd.status === 'downloading' ? 'downloading…'
            : upd.status === 'installing' ? 'installing…'
              : upd.status === 'error' ? 'check failed'
                : upd.checkedAt ? 'checked ' + hm(upd.checkedAt) : 'not checked yet';

  async function onCheck() {
    setBusy('check'); setNote(null);
    try {
      const st = await postJson('/api/update/check');
      setNote(st.status === 'available' ? { text: `v${st.latest} is available.`, tone: 'good' }
        : st.status === 'uptodate' ? { text: 'You are on the latest version.', tone: 'good' }
          : { text: st.error || st.status || 'Check finished.', tone: st.status === 'error' ? 'crit' : '' });
    } catch (e) { setNote({ text: 'Check failed: ' + e.message, tone: 'crit' }); }
    setBusy(null);
  }

  async function onInstall() {
    setBusy('install');
    setNote({ text: 'Downloading the update, this can take a minute…', tone: '' });
    const oldV = data.version;
    const waitFor = (ok, failText) => {
      const t0 = Date.now();
      const poll = async () => {
        if (Date.now() - t0 > 120000) { setNote({ text: failText, tone: 'crit' }); setBusy(null); return; }
        try {
          const h = await fetch('/api/health', { cache: 'no-store' }).then((x) => x.json());
          if (ok(h)) { window.location.reload(); return; }
        } catch (_) { /* old server gone, new one not up yet */ }
        setTimeout(poll, 1500);
      };
      setTimeout(poll, 2000);
    };
    try {
      const r = await postJson('/api/update/install');
      if (!r || r.ok === false) {
        setNote({ text: (r && r.error) || 'Install failed. Download it from the releases page instead.', tone: 'crit' });
        setBusy(null);
        return;
      }
      setNote({ text: `Installed. ${BRAND} is restarting itself, hold on…`, tone: '' });
      waitFor((h) => h && h.ok && h.version && h.version !== oldV,
        `The new version did not come back up. Start it manually (it replaced the old ${exeName(data)}).`);
    } catch (e) {
      // A real HTTP response (403/500) is a failure; only a DROPPED connection
      // means the server is swapping itself out under the request.
      if (e.status) { setNote({ text: 'Install failed: ' + e.message, tone: 'crit' }); setBusy(null); return; }
      setNote({ text: `${BRAND} is restarting…`, tone: '' });
      waitFor((h) => h && h.ok, 'Install may have failed: ' + e.message);
    }
  }

  return { busy, note, upd, available, updText, onCheck, onInstall };
}

function ServerColumn({ data, gfx, theme, onStopped, host }) {
  const { busy, note, upd, available, updText, onCheck, onInstall } = useUpdater(data);
  const uptime = data.generatedAt && data.serverStartTs ? dur(data.generatedAt - data.serverStartTs) : '—';
  // One row per integration + file: the documented effort hook is registered
  // under two hook events, which the payload lists separately.
  const hooks = integrationRows(data.integrations);
  const run = launchInfo(data);
  const hist = data.history || {};
  const gfxOptions = [
    { value: 'auto', label: `Auto · ${gfx && gfx.lite ? 'lite' : 'rich'}`, title: 'Picks Lite when the browser renders in software' },
    { value: 'rich', label: 'Rich' },
    { value: 'lite', label: 'Lite', title: 'No transitions at all' },
  ];

  return (
    <Panel
      span={4}
      className="sys-card sys-server-p lg-12"
      role="region"
      aria-labelledby="sys-server-h"
      title={<><Icon name="server" size={14} /><span id="sys-server-h">Server</span></>}
      ctx={`this machine · ${host}${data.pid ? ' · pid ' + data.pid : ''}`}
    >
     <div className="sys-col sys-server">
      <div className="sys-facts">
      <dl className="kv caps">
        <dt>Version</dt>
        <dd>
          <span className="mono">v{data.version || '?'}</span>
          {available ? <Badge tone="accent" className="sys-upd">v{upd.latest} available</Badge> : null}
        </dd>
        <dt>Updates</dt>
        <dd className={cx('muted', upd.status === 'error' && 'sys-err')} title={upd.status === 'error' && upd.error ? upd.error : undefined}>{updText}</dd>
        <dt>Uptime</dt>
        <dd>{uptime}</dd>
        {data.memory && data.memory.rss > 0 ? (
          <>
            <dt>Memory</dt>
            <dd title="Server process memory: resident set (JS heap in parentheses)">
              {MB(data.memory.rss)} MB <span className="muted">({MB(data.memory.heapUsed)} MB heap)</span>
            </dd>
          </>
        ) : null}
        <dt>Mode</dt>
        <dd>{data.daemon ? 'background' : 'console'} · {data.packaged ? 'exe' : 'source'}</dd>
        {data.home ? (
          <>
            <dt>Data folder</dt>
            <dd className="sys-home">
              <span className="mono" title={data.home}>{data.home}</span>
              <InfoTip
                label="About the data folder"
                text={`The folder keeps its ${FORMER_BRAND} name on purpose: ${BRAND} reads the same settings, history and paired phones, so nothing was moved or renamed.${data.homeMigration && data.homeMigration.status === 'migrated' && data.homeMigration.from ? ` Copied from ${data.homeMigration.from}${data.homeMigration.at ? ' on ' + new Date(data.homeMigration.at).toLocaleDateString() : ''} when ${BRAND} replaced ${FORMER_BRANDS[1]}; the old folder is kept as a backup and never deleted.` : ''}`}
              />
            </dd>
          </>
        ) : null}
        {hooks.length ? (
          <>
            <dt>Claude Code</dt>
            <dd className="sys-hooks">
              {hooks.map((h) => (
                <span
                  key={h.kind + '\u0000' + h.target}
                  className={cx('sys-hook', h.exists === false && 'sys-err')}
                  title={h.events.length ? `${h.target}\nHook events: ${h.events.join(', ')}` : h.target}
                >
                  {h.kind === 'statusline' ? 'status line' : 'effort hook'}
                  {' → '}
                  <span className="mono">{baseName(h.target)}</span>
                  {h.exists === false ? ' (missing)' : h.legacyName ? ' (old name, still works)' : ''}
                </span>
              ))}
            </dd>
          </>
        ) : null}
        <dt>History</dt>
        <dd className="sys-hist">
          {hist.enabled
            ? `${hist.archivedDays || 0} archived ${hist.archivedDays === 1 ? 'day' : 'days'}`
            : 'off'}
          <InfoTip
            label="About history"
            text={`${BRAND} seals each past day’s totals to ${homePath(data, 'history')} so the 90- and 180-day views survive Claude Code’s ~30-day transcript pruning.`}
          />
        </dd>
      </dl>

      <div className="acts">
        {available ? (upd.installSupported ? (
          <Btn variant="primary" size="sm" icon="download" onClick={() => { if (!busy) onInstall(); }} aria-disabled={!!busy || undefined}>
            {busy === 'install' ? 'Updating…' : `Update to v${upd.latest}`}
          </Btn>
        ) : (
          <Btn variant="primary" size="sm" icon="ext" href={upd.releasesUrl} target="_blank" rel="noreferrer">
            Get v{upd.latest}
          </Btn>
        )) : null}
        <Btn size="sm" icon="refresh" onClick={() => { if (!busy) onCheck(); }} aria-disabled={!!busy || undefined}>
          {busy === 'check' ? 'Checking…' : 'Check now'}
        </Btn>
        <StopButton onStopped={onStopped} disabled={busy === 'install'} />
      </div>
      <p className={cx('sys-note', note && note.tone)} role="status" aria-live="polite">{note ? note.text : ''}</p>
      {run.shortcuts ? (
        <p className="hint sys-restart">
          To start again, run <code className="nowrap">{run.cmd}</code>. Its <code className="nowrap">--install-shortcuts</code> flag
          adds Desktop “{BRAND}” and “{BRAND} - Stop” shortcuts.
        </p>
      ) : (
        <p className="hint sys-restart">
          To start again, run <code className="nowrap">{run.cmd}</code>
          {run.source ? <> in the {BRAND} folder</> : <> from the folder it is in</>}.
        </p>
      )}
      </div>

      <div className="appearance">
        <h4 className="sys-sub">Appearance</h4>
        {theme ? (
          <div className="setting">
            <span className="setting-l">Theme</span>
            <Seg
              label="Theme"
              value={theme.pref}
              onChange={theme.set}
              options={[{ value: 'system', label: 'System' }, { value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]}
            />
          </div>
        ) : null}
        <CurrencySetting currency={data.currency} />
        {gfx ? (
          <div className="setting">
            <span className="setting-l">Graphics</span>
            <Seg label="Graphics" value={gfx.mode} onChange={gfx.set} options={gfxOptions} />
            <span className="hint">Auto picks Lite on software-rendered browsers. Lite drops hover transitions; nothing here depends on blur or looping motion.</span>
          </div>
        ) : null}
      </div>
     </div>
    </Panel>
  );
}

// =============================================================================
// Tray icon diagnosis (payload.tray, additive in rc.3): running = a tray polled
// within ~75 s (null = can't tell yet: another copy holds the icon lock, or the
// server just started), starting = spawned < 20 s ago, alive = the process this
// server spawned has not exited, lastError = {code, at, message, kind}.
// =============================================================================
const TRAY_HINTS = {
  policy: 'A Group Policy blocks PowerShell scripts on this PC, so the icon cannot run here.',
  antivirus: 'Your antivirus blocked tray.ps1. Allow it, then Retry.',
  'language-mode': 'PowerShell runs in Constrained Language mode here (an AppLocker or WDAC policy), which the icon cannot run under.',
  lock: 'Another tray process holds the icon but is not answering. End the powershell.exe running tray.ps1 in Task Manager, then Retry.',
  unreachable: 'It could not reach this server on 127.0.0.1.',
};
const exitCodeText = (c) => (c > 0xffff || c < -0xffff ? '0x' + (c >>> 0).toString(16).toUpperCase() : String(c));
// → { stat, state: 'off' | 'on' | 'running' | 'starting' | 'checking' | 'silent' | 'down' }
function trayView(tray, on, pending) {
  if (!on) return { stat: <Stat>Off</Stat>, state: 'off' };
  if (tray.running === undefined) return { stat: <Stat tone="good">On</Stat>, state: 'on' }; // payload without diagnosis
  if (tray.running === true) return { stat: <Stat tone="good">Icon running</Stat>, state: 'running' };
  if (tray.starting || pending) return { stat: <Stat tone="idle">Starting…</Stat>, state: 'starting' };
  if (tray.running === null) return { stat: <Stat tone="idle">Checking…</Stat>, state: 'checking' };
  if (tray.alive) return { stat: <Stat tone="warn">No check-in</Stat>, state: 'silent' };
  return { stat: <Stat tone={tray.lastError ? 'crit' : 'warn'}>Not running</Stat>, state: 'down' };
}

// =============================================================================
// Integrations: one ToggleRow per opt-in
// =============================================================================
function ToggleRow({ title, on, status, busy, disabled, onToggle, children, extra, note, className }) {
  return (
    <div className={cx('tg', !on && 'off', className)}>
      <div className="tg-t">
        <span className="tg-n">{title}</span>
        {status}
      </div>
      {/* Not disabled while busy: disabling the focused switch would drop keyboard focus. */}
      <Switch checked={on} busy={busy} disabled={disabled} onChange={(next) => { if (!busy) onToggle(next); }} label={title} />
      <div className="tg-d">{children}</div>
      {extra ? <div className="tg-x">{extra}</div> : null}
      <p className={cx('tg-note', note && note.tone)} role="status" aria-live="polite">{note ? note.text : ''}</p>
    </div>
  );
}

function Integrations({ data, notify, thresholds, ovr }) {
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null); // { at, text, tone }
  const [keyForm, setKeyForm] = useState(false);
  const [apiKeyForm, setApiKeyForm] = useState(false);
  // Phone access: the pairing code lives only in this component's state (it
  // comes from the enable / pairing / reset replies, never from the payload).
  const [pairing, setPairing] = useState(null);
  // The phone block of the last phone reply, { phone, at }. The polled payload
  // can be up to 10 s old — and a poll sent before the POST can land after its
  // reply — so until a payload GENERATED after the reply arrives, the reply
  // decides status, error and whether the QR shows. Capped at 25 s like the
  // switch overrides, in case this browser's clock and the server's disagree.
  const [phoneReply, setPhoneReply] = useState(null);

  const meters = data.meters || {};
  // Additive (3.0.1): the opt-in Claude login renewal; absent from an older
  // server, supported:false on a copy that doesn't own the port.
  const renew = meters.renew && meters.renew.supported !== false ? meters.renew : null;
  const discord = data.discord || {};
  const meshy = data.meshy;
  const aapi = data.anthropicApi; // absent from a server without the Anthropic API source
  const startup = data.startup || {};
  const tray = data.tray || {};
  const strip = data.strip || {};
  const replyFresh = !!(phoneReply && Date.now() < phoneReply.at + 25000 && !(data.generatedAt >= phoneReply.at));
  const phone = replyFresh ? phoneReply.phone : data.phone; // absent from a server without phone access
  // supported:false = the live home is the legacy ~/.pulse; enabling would fail.
  const phoneUnsupported = !!(phone && phone.supported === false);
  // A code replaced elsewhere (another tab's New code, a server restart) or
  // phone access turned off must not leave a dead QR on screen. codeId is a
  // non-secret id of the current code, in the payload and in every reply.
  // An EDIT code (one phone, ~10 min) is also done once it was scanned or ran
  // out: the payload's editPending then names another id or none.
  const editDone = !!(pairing && pairing.edit && phone && Array.isArray(phone.editors)
    && !(phone.editPending && phone.editPending.id === pairing.edit.id)
    && (phone.editors.some((e) => e.id === pairing.edit.id) || Date.now() >= pairing.edit.expiresAt || data.generatedAt >= pairing.edit.at + 2000));
  const pairingOk = !!(pairing && phone && phone.enabled && !phoneUnsupported
    && !(phone.codeId && pairing.codeId !== phone.codeId) && !editDone);
  useEffect(() => {
    if (!pairing || pairingOk) return;
    setPairing(null);
    // The row's note ("Scan the code below…") must not outlive the QR. A code
    // replaced elsewhere says so; off / unavailable just clears it.
    const replaced = !!(phone && phone.enabled && phone.codeId && pairing.codeId !== phone.codeId);
    if (pairing.edit && !replaced && phone && phone.enabled) {
      const claimed = (phone.editors || []).some((e) => e.id === pairing.edit.id);
      setNote({ at: 'phone', text: claimed ? 'Paired: that phone can now change settings and install updates.'
        : 'The edit code was not scanned in time. Press Pair a phone that can edit for a new one.', tone: claimed ? 'good' : '' });
      return;
    }
    setNote((n) => (n && n.at === 'phone'
      ? (replaced ? { at: 'phone', text: 'The pairing code changed. Press Pair a phone for the current one.', tone: '' } : null)
      : n));
  }, [pairing, pairingOk]); // eslint-disable-line react-hooks/exhaustive-deps
  const pairingShown = pairingOk && phone.status !== 'error' ? pairing : null;

  const actual = {
    meters: !!meters.enabled,
    'meters/renew': !!(renew && renew.enabled),
    discord: !!discord.enabled,
    meshy: !!(meshy && meshy.enabled),
    'anthropic-api': !!(aapi && aapi.enabled),
    startup: !!startup.enabled,
    tray: !!tray.enabled,
    strip: !!strip.enabled,
    phone: !!(phone && phone.enabled),
  };
  // Drop an override once a poll agrees (or it expires).
  const sig = Object.keys(actual).map((k) => k + actual[k]).join(',') + data.generatedAt;
  useEffect(() => { for (const k of Object.keys(actual)) ovr.settle(k, actual[k]); }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = (k) => ovr.get(k, actual[k]);

  async function toggle(key, next, message, failPrefix) {
    if (busy) return;
    setBusy(key);
    setNote(null);
    try {
      const r = await postJson(`/api/${key}/${next ? 'enable' : 'disable'}`);
      ovr.set(key, next);
      const m = message(next, r || {});
      setNote({ at: key, ...(typeof m === 'string' ? { text: m, tone: '' } : m) });
    } catch (e) {
      setNote({ at: key, text: failPrefix + e.message, tone: 'crit' });
    }
    setBusy(null);
  }
  const noteFor = (k) => (note && note.at === k ? note : null);

  // Every phone reply carries `phone` (and, from enable / pairing / reset, the
  // code). Keep the code's id beside it — from the phone block if a reply's
  // pairing lacks one — so a later payload can tell when it was replaced.
  function takePhoneReply(r) {
    if (r && r.phone) setPhoneReply({ phone: r.phone, at: Date.now() });
    const p = r && r.pairing;
    setPairing(p ? { ...p, codeId: p.codeId || (r.phone && r.phone.codeId) || undefined,
      ...(p.edit ? { edit: { ...p.edit, at: Date.now() } } : {}) } : null);
  }
  async function showPairing(withEdit) {
    setBusy(withEdit === true ? 'phone-edit' : 'phone-code'); setNote(null);
    try {
      takePhoneReply(await postJson('/api/phone/pairing' + (withEdit === true ? '?edit=1' : '')));
    } catch (e) { setNote({ at: 'phone', text: 'Couldn’t get the pairing code: ' + e.message, tone: 'crit' }); }
    setBusy(null);
  }
  async function revokeEditor(id) {
    setBusy('phone-revoke'); setNote(null);
    try {
      takePhoneReply(await postJson('/api/phone/editors/revoke?id=' + encodeURIComponent(id)));
      setNote({ at: 'phone', text: 'That phone can no longer change anything. It stays paired, view only.', tone: '' });
    } catch (e) { setNote({ at: 'phone', text: 'Couldn’t revoke it: ' + e.message, tone: 'crit' }); }
    setBusy(null);
  }
  async function newPhoneCode() {
    setBusy('phone-reset'); setNote(null);
    try {
      takePhoneReply(await postJson('/api/phone/reset'));
      setNote({ at: 'phone', text: 'New code ready. Phones paired with the old one are unpaired; scan this one.', tone: 'good' });
    } catch (e) { setNote({ at: 'phone', text: 'Couldn’t make a new code: ' + e.message, tone: 'crit' }); }
    setBusy(null);
  }

  async function removeMeshyKey() {
    setBusy('meshy-key'); setNote(null);
    try {
      await postJson('/api/meshy/enable', { key: '' }); // body, never a URL
      setNote({ at: 'meshy', text: 'Key removed. Meshy stays paused until you add a new one.', tone: '' });
    } catch (e) { setNote({ at: 'meshy', text: 'Couldn’t remove the key: ' + e.message, tone: 'crit' }); }
    setBusy(null);
  }

  async function removeApiKey() {
    setBusy('aapi-key'); setNote(null);
    try {
      await postJson('/api/anthropic-api/key', { key: '' }); // body, never a URL
      setNote({ at: 'anthropic-api', text: 'Key removed, and the stored hourly API rows with it (days already sealed into history stay in your totals, like every source). Add a key to read the usage again.', tone: '' });
    } catch (e) { setNote({ at: 'anthropic-api', text: 'Couldn’t remove the key: ' + e.message, tone: 'crit' }); }
    setBusy(null);
  }

  // ---- status words ----
  const metersStat = !on('meters') ? <Stat>Off</Stat>
    : meters.status === 'ok' ? <Stat tone="good">Live{meters.fetchedAt ? ' · ' + ago(meters.fetchedAt) : ''}</Stat>
      : meters.status === 'no-login' ? <Stat tone="warn">No login found</Stat>
        : meters.status === 'expired' ? <Stat tone="warn">Login expired</Stat>
          : meters.status === 'rate-limited' ? <Stat tone="warn" title={meters.error || undefined}>Rate-limited</Stat>
            : meters.status === 'error' ? <Stat tone="crit" title={meters.error || undefined}>Error</Stat>
              : <Stat tone="idle">Connecting…</Stat>;
  const renewStat = !renew ? null
    : !on('meters/renew') ? <Stat>Off</Stat>
    : !on('meters') ? <Stat tone="warn">Needs account meters</Stat>
    : renew.status === 'running' ? <Stat tone="idle">Renewing…</Stat>
    : renew.status === 'renewed' ? <Stat tone="good">{'Renewed' + (renew.at ? ' · ' + ago(renew.at) : '')}</Stat>
    : renew.status === 'failed' ? <Stat tone="crit" title={renew.error || undefined}>Couldn’t renew</Stat>
    : renew.status === 'unavailable' ? <Stat tone="warn" title={renew.error || undefined}>{/not found/i.test(renew.error || '') ? 'Claude Code CLI not found' : 'Unavailable'}</Stat>
    : <Stat tone="good">On</Stat>;
  const renewExtra = !renew || !on('meters/renew') ? null
    : renew.status === 'running' ? <span className="hint">Asking Claude Code to renew its login{renew.method === 'request' ? ' with one short request' : ''}…</span>
    : renew.status === 'renewed' && renew.at ? <span className="hint">Last renewed {ago(renew.at)}{renew.method === 'request' ? ' with one short request' : ' by Claude Code’s login check'}.</span>
    : (renew.status === 'failed' || renew.status === 'unavailable') && renew.error ? <span className="hint sys-renew-err"><b>{renew.error}</b>{/[.!?)]$/.test(renew.error) ? '' : '.'}</span>
    : null;
  const discordStat = !on('discord') ? <Stat>Off</Stat>
    : discord.status === 'ok' ? <Stat tone="good">Connected</Stat>
      : discord.status === 'discord-not-found' ? <Stat tone="warn">Waiting for Discord</Stat>
        : discord.status === 'no-client-id' ? <Stat tone="warn" title={discord.error || undefined}>Needs a client id</Stat>
          : discord.status === 'error' ? <Stat tone="crit" title={discord.error || undefined}>Error</Stat>
            : <Stat tone="idle">Connecting…</Stat>;
  const meshyStat = !meshy ? null : !on('meshy') ? <Stat>Off</Stat>
    : (!meshy.hasKey || meshy.status === 'no-key') ? <Stat tone="warn">No key yet</Stat>
      : meshy.status === 'error' ? <Stat tone="crit" title={meshy.error || undefined}>Error</Stat>
        : meshy.status === 'stale' && meshy.fetchedAt ? <Stat tone="warn" title={meshy.error || undefined}>Stale</Stat>
          : meshy.status === 'ok' ? <Stat tone="good">Key set</Stat>
            : <Stat tone="idle">Reading…</Stat>;
  const aapiStat = !aapi ? null
    : aapi.supported === false ? <Stat tone="warn" title={aapi.reason || undefined}>Unavailable</Stat>
    : !on('anthropic-api') ? <Stat>Off</Stat>
    : !aapi.hasKey ? <Stat tone="warn">No key yet</Stat>
    : aapi.status === 'missing-key' ? <Stat tone="warn" title={aapi.error || undefined}>Key unusable</Stat>
    : aapi.status === 'expired' ? <Stat tone="crit" title={aapi.error || undefined}>Key rejected</Stat>
    : aapi.status === 'error' ? <Stat tone="crit" title={aapi.error || undefined}>Error</Stat>
    : aapi.status === 'stale' ? <Stat tone="warn" title={aapi.error || undefined}>Stale</Stat>
    : aapi.status === 'ok' ? <Stat tone="good">Live{aapi.fetchedAt ? ' · ' + ago(aapi.fetchedAt) : ''}</Stat>
    : <Stat tone="idle">Reading…</Stat>;
  const aapiEx = apiExcluded(aapi);
  const aapiCheck = (k) => (/^sk-ant-admin/.test(k) ? null
    : 'This doesn’t look like an Admin API key (sk-ant-admin01-…). Only an organization’s Admin key can read its usage.');
  const aapiDetails = aapi && on('anthropic-api') && aapi.hasKey ? (
    <span className="hint sys-aapi">
      {aapi.billedThrough
        ? <>Billed by Anthropic through <b>{formatReset(aapi.billedThrough)}</b> ({ago(aapi.billedThrough)}){aapi.estimatedFrom
          ? '; the hours after that are list-price estimates (marked est) until the billed figure arrives' : ''}. </>
        : aapi.billedUnavailable ? null : aapi.status === 'ok' ? <>No billed usage reported yet. </> : null}
      {aapi.gap ? <>No figures yet for <b>{formatReset(aapi.gap.from)}</b> – <b>{formatReset(aapi.gap.to)}</b>: the hourly estimates reach back a week at most, and the billed read hasn’t caught up. </> : null}
      {aapi.billedUnavailable ? <>Anthropic doesn’t offer billed usage for this organization (the Usage and Cost Analytics API answered 400, e.g. with HIPAA readiness), so no billed figures will come; only recent list-price estimates are shown, and the ones that can’t be told apart from Claude Code are never shown. </> : null}
      {aapiEx.includeClaudeCode
        ? <>Counting everything the organization reports, Claude Code included (anthropicApiIncludeClaudeCode). </>
        : aapiEx.any ? (
          <>Left out over the last 30 days so nothing is counted twice:{' '}
            {[aapiEx.cc > 0 ? <span key="cc"><b>{money(aapiEx.cc)}</b> of Claude Code usage (this PC’s logs already count it)</span> : null,
              aapiEx.other > 0 ? <span key="o"><b>{money(aapiEx.other)}</b> Anthropic couldn’t attribute to a product</span> : null,
              aapiEx.withheld > 0 ? <span key="w"><b>{money(aapiEx.withheld)}</b> of recent hours that can’t be told apart from Claude Code yet (keyless use, keys Claude Code used, keys not billed yet or with usage Anthropic couldn’t attribute){aapi.billedUnavailable ? '' : '; the part that isn’t Claude Code appears once billed'}</span> : null]
              .filter(Boolean).reduce((a, x, i) => (i ? [...a, '; ', x] : [x]), [])}.{' '}
          </>
        ) : null}
      {aapiEx.keys > 0 ? <><b>{money(aapiEx.keys)}</b> of usage by the {aapiEx.keyCount === 1 ? 'key' : aapiEx.keyCount + ' keys'} in anthropicApiExcludeKeys is left out (another source counts it). </> : null}
      {(aapi.status === 'expired' || aapi.status === 'error' || aapi.status === 'stale' || aapi.status === 'missing-key') && aapi.error ? <><b>{aapi.error}</b> </> : null}
      {aapi.estimateError ? <>Estimates: {aapi.estimateError}. </> : null}
    </span>
  ) : null;
  const onOff = (k) => (on(k) ? <Stat tone="good">On</Stat> : <Stat>Off</Stat>);
  const phoneStat = !phone ? null
    : phoneUnsupported ? <Stat tone="warn" title={phone.reason || undefined}>Unavailable</Stat>
    : !on('phone') ? <Stat>Off</Stat>
    : phone.status === 'listening'
      ? <Stat tone="good">{'On · port ' + phone.port + (phone.lastSeen ? ' · phone seen ' + ago(phone.lastSeen) : '')}</Stat>
      : phone.status === 'error' ? <Stat tone="crit" title={phone.error || undefined}>Error</Stat>
        : <Stat tone="idle">Starting…</Stat>;

  const perm = notify ? notify.permission : 'unsupported';
  const alertStat = perm === 'granted' ? <Stat tone="good">Allowed</Stat>
    : perm === 'denied' ? <Stat tone="warn">Blocked in this browser</Stat>
      : perm === 'unsupported' ? <Stat>Not supported here</Stat>
        : <Stat>Not allowed yet</Stat>;
  const th = (thresholds && thresholds.length ? thresholds : [80, 95]).join(' / ');
  const agent = agentWord(data.agentState);
  // A failed post-update strip refresh (payload.strip.refresh, additive): the
  // server retries it — on a timer (retryAt), else at its next start while
  // retriesLeft > 0 — and after the last attempt the strip is updated by hand.
  const sr = strip.refresh && strip.refresh.status === 'failed' ? strip.refresh : null;
  const releasesUrl = data.update && data.update.releasesUrl;
  const stripRefreshNote = sr ? (
    <span className="hint sys-strip-refresh">
      <b>Couldn’t update the strip{sr.version ? ` to v${sr.version}` : ''}:</b> {String(sr.error || 'unknown error')}.{' '}
      {sr.checking ? 'Retrying now…'
        : sr.retryAt ? `Retrying in ~${Math.max(1, Math.round((sr.retryAt - Date.now()) / 60000))} min.`
          : sr.retriesLeft > 0 ? `Retrying at the next start of ${BRAND}.`
            : releasesUrl
              ? <>Get {STRIP_EXE_NAME} from the <a className="lnk" href={releasesUrl} target="_blank" rel="noreferrer">release page</a>.</>
              : <>Get {STRIP_EXE_NAME} from the release page.</>}
    </span>
  ) : null;
  // Tray icon: say what the process is doing, and why it is not there.
  const trayV = trayView(tray, on('tray'), on('tray') && !tray.enabled);
  const trayErr = tray.lastError;
  const trayRetry = (
    <Btn size="sm" icon="refresh" disabled={busy === 'tray'}
      onClick={() => toggle('tray', true, () => 'Starting the tray icon again…', 'Retry failed: ')}>
      {busy === 'tray' ? 'Retrying…' : 'Retry'}
    </Btn>
  );
  const trayFiles = (
    <>See <span className="mono">burnglass.log</span> and <span className="mono">tray-error.log</span> in <span className="mono">{homePath(data)}</span>.</>
  );
  const trayExtra = trayV.state === 'running' ? (
    <span className="hint">Windows hides new tray icons behind the ^ chevron at the right of the taskbar. Drag {BRAND} out of it to keep it visible.</span>
  ) : trayV.state === 'checking' ? (
    <span className="hint">{trayErr && trayErr.kind === 'lock'
      ? 'Another tray process holds the icon. Waiting for it to check in…'
      : 'Waiting for the tray icon to check in…'}</span>
  ) : trayV.state === 'silent' ? (
    <>
      <span className="hint sys-tray-err">
        <b>Started{tray.spawnedAt ? ' ' + ago(tray.spawnedAt) : ''}, but it has not checked in.</b> {trayFiles}
      </span>
      {trayRetry}
    </>
  ) : trayV.state === 'down' ? (
    <>
      <span className="hint sys-tray-err">
        {trayErr ? (
          <>
            <b>{trayErr.code === null || trayErr.code === undefined ? 'Not started:' : `Exited with code ${exitCodeText(trayErr.code)}:`}</b>{' '}
            {trayErr.message || 'no output.'}{/[.!?)]$/.test(trayErr.message || '.') ? '' : '.'}{' '}
            {TRAY_HINTS[trayErr.kind] ? TRAY_HINTS[trayErr.kind] + ' ' : ''}
          </>
        ) : <><b>The icon is not checking in.</b> It stops when you choose Exit tray from its menu.{' '}</>}
        {trayFiles}
      </span>
      {trayRetry}
    </>
  ) : null;

  return (
    <Panel
      span={8}
      className="sys-card sys-int-p"
      role="region"
      aria-labelledby="sys-int-h"
      title={<span id="sys-int-h">Integrations</span>}
      desc="All opt-in · credentials only ever go to their own provider."
    >
     <div className="sys-col sys-int">
      <div className="toggles">
        <ToggleRow
          title="Account meters"
          on={on('meters')}
          status={metersStat}
          busy={busy === 'meters'}
          note={noteFor('meters')}
          onToggle={(next) => toggle('meters', next, (n) => (n
            ? 'Account meters on. The limit gauges appear on the next refresh (~10 s).'
            : 'Account meters off.'), 'Meters toggle failed: ')}
        >
          Official 5-hour and weekly limits from api.anthropic.com, plus Codex plan limits and account tokens from
          chatgpt.com. Uses the logins those tools already saved, read-only.
        </ToggleRow>

        {renew ? (
          <ToggleRow
            title="Keep the Claude login fresh"
            on={on('meters/renew')}
            status={renewStat}
            busy={busy === 'meters/renew'}
            note={noteFor('meters/renew')}
            extra={renewExtra}
            onToggle={(next) => toggle('meters/renew', next, (n, r) => {
              if (!n) return 'Off. The meters wait for a Claude Code session to renew the login again.';
              const st = r.renew ? r.renew.status : null;
              if (st === 'running') return 'On. The saved login is expired: asking Claude Code to renew it now…';
              if (st === 'unavailable') return { text: (r.renew && r.renew.error) || 'Claude Code CLI not found.', tone: 'warn' };
              return 'On. Next time the saved login expires, Claude Code is asked to renew it.';
            }, 'Toggle failed: ')}
          >
            When the account meters find the saved Claude Code login expired, {BRAND} runs Claude Code’s own CLI so it
            renews its login: <code>claude auth status</code>, and only if that isn’t enough one short Haiku request
            (it counts toward your plan like any message). {BRAND} never touches the login itself.
          </ToggleRow>
        ) : null}

        <ToggleRow
          title="Discord presence"
          on={on('discord')}
          status={discordStat}
          busy={busy === 'discord'}
          note={noteFor('discord')}
          onToggle={(next) => toggle('discord', next, (n, r) => {
            const st = r.discord ? r.discord.status : null;
            if (!n) return 'Discord presence off.';
            if (st === 'ok') return { text: 'Discord presence live. Check your profile.', tone: 'good' };
            if (st === 'no-client-id') return { text: (r.discord && r.discord.error) || `Set discordClientId in ${homePath(data, 'config.json')} first.`, tone: 'warn' };
            if (st === 'discord-not-found') return { text: 'On. Waiting for the Discord desktop app (is it running?).', tone: 'warn' };
            return 'Discord presence on. Connecting…';
          }, 'Discord toggle failed: ')}
          extra={on('discord') && agent ? <span className="hint">Right now: <b>{agent}</b></span> : null}
        >
          Shows today, 7-day and all-time usage with model, effort and session count on your Discord profile through the
          desktop app’s local socket. Anyone who can see your profile sees it.
        </ToggleRow>

        {meshy ? (
          <ToggleRow
            title="Meshy credits"
            on={on('meshy')}
            status={meshyStat}
            busy={busy === 'meshy'}
            note={noteFor('meshy')}
            onToggle={(next) => {
              if (!next) setKeyForm(false);
              toggle('meshy', next, (n) => (n
                ? (meshy.hasKey
                  ? 'Meshy on. The credits panel appears on the next refresh (~10 s).'
                  : 'Meshy on. Add your API key and ' + BRAND + ' starts reading your credit balance.')
                : 'Meshy off. ' + BRAND + ' stops calling api.meshy.ai; your key stays in ' + homePath(data, 'config.json') + ' until you remove it.'),
              'Meshy toggle failed: ');
            }}
            extra={on('meshy') ? (keyForm ? (
              <MeshyKeyForm
                className="sys-kf"
                hasKey={!!meshy.hasKey}
                allowRemove={false}
                autoFocus
                onDone={() => { setKeyForm(false); setNote({ at: 'meshy', text: 'Key saved. The credits panel updates on the next refresh.', tone: 'good' }); }}
                onCancel={() => setKeyForm(false)}
              />
            ) : meshy.hasKey ? (
              <>
                <Btn size="sm" icon="key" onClick={() => setKeyForm(true)} disabled={busy === 'meshy-key'}>Replace key</Btn>
                <Btn size="sm" variant="ghost" onClick={removeMeshyKey} disabled={busy === 'meshy-key'}>
                  {busy === 'meshy-key' ? 'Removing…' : 'Remove key'}
                </Btn>
              </>
            ) : (
              <Btn size="sm" variant="primary" icon="key" onClick={() => setKeyForm(true)}>Add key</Btn>
            )) : null}
          >
            Balance and per-task credits from api.meshy.ai with a key you paste. Kept in {homePath(data, 'config.json')} and never
            logged or shown back.
          </ToggleRow>
        ) : null}

        {aapi && aapi.supported === false ? (
          <ToggleRow title="Anthropic API usage" on={false} status={aapiStat} disabled onToggle={() => {}}>
            {aapi.reason || `Anthropic API usage isn’t available while ${BRAND} runs on its old data folder.`}
          </ToggleRow>
        ) : aapi ? (
          <ToggleRow
            title="Anthropic API usage"
            on={on('anthropic-api')}
            status={aapiStat}
            busy={busy === 'anthropic-api'}
            note={noteFor('anthropic-api')}
            onToggle={(next) => {
              if (!next) setApiKeyForm(false);
              toggle('anthropic-api', next, (n) => (n
                ? (aapi.hasKey
                  ? 'Anthropic API usage on. The first read can take a minute; it then appears as its own source.'
                  : 'On. Add an Admin API key and ' + BRAND + ' starts reading the organization’s usage.')
                : 'Off. ' + BRAND + ' stops calling the Admin API and deletes its stored hourly API rows (days already sealed into history stay in your totals, like every source); your key stays in ' + homePath(data, 'config.json') + ' until you remove it.'),
              'Anthropic API toggle failed: ');
            }}
            extra={on('anthropic-api') ? (
              <>
                {apiKeyForm ? (
                  <MeshyKeyForm
                    className="sys-kf"
                    endpoint="/api/anthropic-api/key"
                    name="Anthropic Admin API key"
                    hint="sk-ant-admin01-…"
                    check={aapiCheck}
                    hasKey={!!aapi.hasKey}
                    allowRemove={false}
                    autoFocus
                    onDone={(kind, r) => {
                      setApiKeyForm(false);
                      setNote(r && r.warning
                        ? { at: 'anthropic-api', text: r.warning, tone: 'warn' }
                        : { at: 'anthropic-api', text: 'Key saved. The usage appears as the Anthropic API source on the next refresh.', tone: 'good' });
                    }}
                    onCancel={() => setApiKeyForm(false)}
                  />
                ) : aapi.hasKey ? (
                  <>
                    <Btn size="sm" icon="key" onClick={() => setApiKeyForm(true)} disabled={busy === 'aapi-key'}>Replace key</Btn>
                    <Btn size="sm" variant="ghost" onClick={removeApiKey} disabled={busy === 'aapi-key'}>
                      {busy === 'aapi-key' ? 'Removing…' : 'Remove key'}
                    </Btn>
                  </>
                ) : (
                  <Btn size="sm" variant="primary" icon="key" onClick={() => setApiKeyForm(true)}>Add key</Btn>
                )}
                {aapi.hasKey && aapi.keyLooksAdmin === false && !apiKeyForm
                  ? <span className="hint sys-aapi">The stored key doesn’t look like an Admin API key (sk-ant-admin01-…).</span> : null}
                {aapiDetails}
              </>
            ) : aapi.hasKey ? (
              // Off with a stored key: removable without turning the source back on
              // (which would send the key to Anthropic once more).
              <Btn size="sm" variant="ghost" onClick={removeApiKey} disabled={busy === 'aapi-key'}>
                {busy === 'aapi-key' ? 'Removing…' : 'Remove key'}
              </Btn>
            ) : null}
          >
            Your Console organization’s API usage as its own spend source, with an Admin API key you paste (an org admin
            creates one under Settings → Admin keys; an individual Console account must set up an organization first).
            Billed figures arrive 4–24 h late; the hours after them are list-price estimates. Claude Code usage on the
            org is left out, because this PC’s logs already count it; calls Cline, Roo Code, Continue or a custom source make with the org’s keys are in their own source too (list such keys in anthropicApiExcludeKeys). The key is kept in {homePath(data, 'config.json')},
            sent only to api.anthropic.com and never logged or shown back.
          </ToggleRow>
        ) : null}

        {startup.supported ? (
          <ToggleRow
            title="Start with Windows"
            on={on('startup')}
            status={onOff('startup')}
            busy={busy === 'startup'}
            note={noteFor('startup')}
            onToggle={(next) => toggle('startup', next, (n) => (n
              ? `${BRAND} will start with Windows, server only, no browser window. Turn it off here or in Task Manager → Startup.`
              : `Startup entry removed. ${BRAND} no longer starts with Windows.`), 'Could not change the startup setting: ')}
          >
            Adds a per-user <code className="nowrap" title="HKCU\Software\Microsoft\Windows\CurrentVersion\Run">HKCU\…\Run</code> entry
            that launches <code className="nowrap">{launchInfo(data).cmd} --no-open</code> at login. No admin rights needed; remove it here or in Task Manager.
          </ToggleRow>
        ) : null}

        {tray.supported ? (
          <ToggleRow
            title="Tray icon"
            on={on('tray')}
            status={trayV.stat}
            busy={busy === 'tray'}
            note={noteFor('tray')}
            extra={trayExtra}
            onToggle={(next) => toggle('tray', next, (n) => (n
              ? `Tray icon starting. Windows hides new icons behind the ^ chevron; drag ${BRAND} onto the taskbar once to pin it.`
              : 'Tray off. It exits within ~30 seconds.'), 'Could not toggle the tray: ')}
          >
            Live 5-hour badge (weekly on an account with no 5-hour limit) in the notification area. Click it to open the mini view.
          </ToggleRow>
        ) : null}

        {strip.supported ? (
          <ToggleRow
            title={`${BRAND} Strip`}
            on={on('strip')}
            status={on('strip') && !strip.path ? <Stat tone="warn">Exe not found</Stat>
              : sr ? <Stat tone="warn" title={String(sr.error || '')}>Update failed</Stat> : onOff('strip')}
            busy={busy === 'strip'}
            note={noteFor('strip')}
            extra={stripRefreshNote}
            onToggle={(next) => toggle('strip', next, (n, r) => {
              if (!n) return 'Strip off. It exits within a minute.';
              return r.strip && r.strip.path
                ? `${BRAND} Strip starting on your taskbar. Drag it anywhere; click it for the popover.`
                : { text: `On, but ${STRIP_EXE_NAME} was not found. Put it ${launchInfo(data).source ? 'in ' + homePath(data, 'bin') : 'next to ' + exeName(data)} (or set "stripPath" in ${homePath(data, 'config.json')}).`, tone: 'warn' };
            }, 'Strip toggle failed: ')}
          >
            Taskbar strip companion with a popover dashboard.
          </ToggleRow>
        ) : null}

        {phone && phoneUnsupported ? (
          // Shown, not hidden: the row says why it can't be turned on here.
          <ToggleRow title="Phone access" on={false} status={phoneStat} disabled onToggle={() => {}}>
            {phone.reason || `Phone access isn’t available while ${BRAND} runs on its old data folder.`}
          </ToggleRow>
        ) : phone ? (
          <ToggleRow
            title="Phone access"
            on={on('phone')}
            status={phoneStat}
            busy={busy === 'phone'}
            note={noteFor('phone')}
            onToggle={(next) => toggle('phone', next, (n, r) => {
              takePhoneReply(r);
              if (!n) return 'Phone access off. Every paired phone is unpaired.';
              if (r.phone && r.phone.status === 'error') return { text: r.phone.error || 'Couldn’t start listening.', tone: 'crit' };
              return { text: 'On. Scan the code below with your phone.', tone: 'good' };
            }, 'Phone access toggle failed: ')}
            extra={on('phone') ? (
              phone.status === 'error' ? (
                <>
                  <span className="hint sys-tray-err"><b>Not listening:</b> {phone.error || 'unknown error'}.</span>
                  <Btn size="sm" icon="refresh" disabled={busy === 'phone'}
                    onClick={() => toggle('phone', true, (n, r) => {
                      takePhoneReply(r);
                      return r.phone && r.phone.status === 'error'
                        ? { text: r.phone.error || 'Still not listening.', tone: 'crit' }
                        : { text: 'Listening again.', tone: 'good' };
                    }, 'Retry failed: ')}>
                    {busy === 'phone' ? 'Retrying…' : 'Retry'}
                  </Btn>
                </>
              ) : pairingShown ? (
                <span className="hint">The pairing code is shown below the switches.</span>
              ) : (
                <>
                  {(phone.addresses || []).length ? (
                    <span className="hint">Paired phones open <span className="mono nowrap">{phone.addresses[0].url}</span></span>
                  ) : null}
                  {/* Firewall rules belong to one program path: after an installer
                      upgrade the sign-in entry starts a new file (nightglass.exe)
                      that Windows asks about again — unanswered or dismissed, it is
                      blocked while this row still says On. Shown only until a
                      paired phone has connected since this start. */}
                  {phone.status === 'listening' && !phone.lastSeen
                    && ((data.tray && data.tray.supported) || (data.startup && data.startup.supported)) ? (
                    <span className="hint">
                      Phone can’t connect? Windows Firewall asks again for every new program file (for example after an
                      installer upgrade): allow <span className="mono nowrap">{launchInfo(data).source ? 'node.exe' : exeName(data)}</span> on <b>Private</b> networks.
                    </span>
                  ) : null}
                  <Btn size="sm" icon="mini" disabled={busy === 'phone-code'} onClick={() => showPairing(false)}>
                    {busy === 'phone-code' ? 'Loading…' : 'Pair a phone'}
                  </Btn>
                  <Btn size="sm" variant="ghost" icon="edit" disabled={busy === 'phone-edit'} onClick={() => showPairing(true)}
                    title="A one-time code for ONE phone, valid 10 minutes: that phone can change budgets, plan costs, Claude accounts and the display currency, and install updates.">
                    {busy === 'phone-edit' ? 'Loading…' : 'Pair a phone that can edit'}
                  </Btn>
                </>
              )
            ) : null}
          >
            Open this dashboard on your phone over your home Wi-Fi. View only by default: settings stay on this PC. Each
            phone pairs once with a QR code; other devices on the network get nothing.
            {on('phone') && Array.isArray(phone.editors) && phone.editors.length ? (
              <span className="phone-editors">
                {phone.editors.map((e, i) => (
                  <span key={e.id} className="phone-editor">
                    <span className="hint">
                      Phone {i + 1} can edit · paired {ago(e.pairedAt)}{e.lastSeen ? ' · last used ' + ago(e.lastSeen) : ''}
                    </span>
                    <Btn size="sm" variant="ghost" disabled={busy === 'phone-revoke'} onClick={() => revokeEditor(e.id)}>Revoke editing</Btn>
                  </span>
                ))}
              </span>
            ) : null}
          </ToggleRow>
        ) : null}

        <ToggleRow
          title="Desktop alerts"
          on={perm === 'granted'}
          status={alertStat}
          disabled={perm !== 'default'}
          onToggle={(next) => { if (next && notify) notify.request(); }}
          extra={perm === 'default' ? <Btn size="sm" onClick={() => notify && notify.request()}>Allow notifications</Btn>
            : perm === 'granted' ? <span className="hint">To turn them off, change this site’s notification setting in your browser.</span>
              : perm === 'denied' ? <span className="hint">Allow notifications for this page in your browser’s site settings, then reload.</span>
                : null}
        >
          Browser notifications when any limit passes {th}%, or on unusual spend. Needs a one-time permission from this browser.
        </ToggleRow>
      </div>
      {/* Its own block, not a wide cell of the hairline grid: a full-row cell
          left an empty grey cell beside the row before it. */}
      {pairingShown ? (
        <div className="phone-box" role="region" aria-labelledby="sys-pair-h">
          <h4 id="sys-pair-h" className="sys-sub">{pairingShown.edit ? 'Pair a phone that can edit' : 'Pair a phone'}</h4>
          <PhonePairing
            data={data}
            phone={phone}
            pairing={pairingShown}
            busy={busy === 'phone-reset'}
            onNewCode={newPhoneCode}
            onHide={() => { setPairing(null); setNote((n) => (n && n.at === 'phone' ? null : n)); }}
          />
        </div>
      ) : null}
     </div>
    </Panel>
  );
}

// =============================================================================
// Discord images: 6 slots, only the edited ones are POSTed
// =============================================================================
// Discord large-image slots: an https link (the only way Discord animates a
// GIF) or an uploaded Art Asset key; empty = the built-in art. No preview on
// purpose — rendering the link here would make the dashboard fetch it.
// Empty Claude slots show the built-in ANIMATED Clawd (server
// DISCORD_DEFAULT_CLAUDE_ART, links pinned to the v2.0.0 tag); a state slot
// left empty uses the Claude Code image first when one is set. Empty Codex /
// Antigravity slots show their animated sets (DISCORD_EXTRA_ART_BASE); an empty
// Antigravity slot still uses the Idle image first when one is set.
const DISCORD_IMAGE_ROWS = [
  ['claude', 'Claude Code', 'built-in: Clawd asleep (animated)'],
  ['claudeWorking', 'Claude — working', 'built-in: Clawd hammering (animated)'],
  ['claudeThinking', 'Claude — thinking', 'built-in: Clawd typing (animated)'],
  ['claudeWaiting', 'Claude — waiting on you', 'built-in: Clawd with a “!” (animated)'],
  ['codex', 'Codex', 'built-in: Codex terminal (animated)'],
  ['antigravity', 'Antigravity', 'empty: the Idle image, else the Gemini star (animated)'],
  ['idle', 'Idle', 'pulse (uploaded art)'],
];
const rowValues = (src) => Object.fromEntries(DISCORD_IMAGE_ROWS.map(([k]) => [k, (src && src[k]) || '']));

// During the holiday season (payload.discord.festive.active) an empty slot shows
// the festive set, so the placeholders say so instead of naming the usual art.
const festivePlaceholder = (def, festive) => (festive && festive.active ? 'holiday art (animated)' : def);

export function DiscordImagesForm({ images, idPrefix, configPath = 'config.json', festive = null }) {
  const fromServer = rowValues(images);
  const sig = DISCORD_IMAGE_ROWS.map(([k]) => fromServer[k]).join('\n');
  // The dashboard polls every ~10 s, so right after a save the props are
  // stale. The save's own reply is the baseline until a NEWER poll arrives
  // (whatever it says — incl. a hand edit of config.json — then wins).
  const [saved, setSaved] = useState(null); // { images, sig } | null
  const base = saved && saved.sig === sig ? saved.images : fromServer;
  const [edits, setEdits] = useState({}); // only the fields the user touched
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { if (saved && saved.sig !== sig) setSaved(null); }, [sig, saved]);
  const shown = {};
  for (const [k] of DISCORD_IMAGE_ROWS) shown[k] = k in edits ? edits[k] : base[k];
  const dirty = DISCORD_IMAGE_ROWS.filter(([k]) => k in edits && edits[k].trim() !== base[k]).map(([k]) => k);
  const edit = (k, v) => { setEdits((cur) => ({ ...cur, [k]: v })); setMsg(null); };

  async function save() {
    // ONLY the changed slots: a stale or hand-edited value in another field can
    // never be overwritten, or block the save by failing validation.
    const body = {};
    for (const k of dirty) body[k] = edits[k].trim();
    if (!Object.keys(body).length) return;
    setBusy(true); setMsg(null);
    try {
      const r = await postJson('/api/discord/images', body);
      const got = (r.discord && r.discord.images) || {};
      setSaved({ images: rowValues(got), sig });
      setEdits({});
      setMsg({ bad: false, text: 'Saved. Discord shows it on the next update (a new link can take a few seconds the first time).' });
    } catch (e) { setMsg({ bad: true, text: 'Couldn’t save: ' + e.message }); }
    setBusy(false);
  }

  return (
    <div className="disc-form">
      <div className="imgs">
        {DISCORD_IMAGE_ROWS.map(([k, label, def]) => (
          <Field key={k} label={label} htmlFor={idPrefix + k}>
            <Input
              id={idPrefix + k}
              mono
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder={k === 'idle' || k === 'antigravity' ? (festive && festive.active ? (k === 'idle' ? 'holiday art (animated)' : 'empty: the Idle image, else holiday art (animated)') : def) : festivePlaceholder(def, festive)}
              value={shown[k]}
              disabled={busy}
              onChange={(e) => edit(k, e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && dirty.length && !busy) save(); }}
            />
          </Field>
        ))}
      </div>
      <div className="formacts">
        <Btn variant="primary" size="sm" disabled={busy || !dirty.length} onClick={save}>{busy ? 'Saving…' : 'Save images'}</Btn>
        {dirty.length > 0 && !busy ? <Btn variant="ghost" size="sm" onClick={() => { setEdits({}); setMsg(null); }}>Cancel</Btn> : null}
        <span className={cx('hint', 'disc-msg', msg && (msg.bad ? 'bad' : 'ok'))} role="status" aria-live="polite">
          {msg ? msg.text : dirty.length ? `${dirty.length} unsaved ${dirty.length === 1 ? 'change' : 'changes'}` : 'Saved to ' + configPath}
        </span>
      </div>
    </div>
  );
}

// Holiday art: built-in art turns festive from Dec 1 to Jan 6 (local time).
// Automatic by default; this switch is the opt-out. Images you set always win.
// The whole festive block of the save reply is kept until a NEWER poll arrives,
// so the switch, its hint and the image placeholders (which read `active`)
// all follow the reply at once instead of the stale props.
const FESTIVE_DEFAULT = { enabled: true, active: false, season: false, from: '12-01', to: '01-06' };
function useFestive(polled) {
  const base = polled || FESTIVE_DEFAULT;
  const sig = JSON.stringify(base);
  const [sent, setSent] = useState(null); // { festive, sig } — the reply until a newer poll arrives
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { if (sent && sent.sig !== sig) setSent(null); }, [sig, sent]);
  const festive = sent && sent.sig === sig ? sent.festive : base;
  async function change(next) {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await postJson('/api/discord/festive', { enabled: next });
      const got = r && r.discord && r.discord.festive;
      setSent({ festive: got ? { ...FESTIVE_DEFAULT, ...got } : { ...base, enabled: next }, sig });
    } catch (e) { setMsg('Couldn’t save: ' + e.message); }
    setBusy(false);
  }
  return { festive, busy, msg, change };
}

function FestiveSwitch({ festive, busy, msg, onChange, canEdit, id }) {
  if (!canEdit) return null;
  const f = festive;
  const hint = msg ? msg
    : !f.enabled ? 'Off: the usual built-in art stays all year.'
      : f.active ? 'On now. Any image you set below still replaces it.'
        : f.season ? 'It’s the holiday season, but this copy isn’t showing holiday art (live-state art is off, or this is an unreleased build).'
          : 'Automatic: the built-in art turns festive from Dec 1 to Jan 6.';
  return (
    <div className="disc-festive">
      <Switch checked={f.enabled} busy={busy} disabled={busy} onChange={onChange} label="Holiday art (Dec 1 – Jan 6)" id={id} />
      <span className="disc-festive-t"><b>Holiday art (Dec 1 – Jan 6)</b></span>
      <span className={cx('hint', msg && 'bad')} role="status" aria-live="polite">{hint}</span>
    </div>
  );
}

function DiscordImages({ discord, configPath, canEdit = true }) {
  const fest = useFestive(discord.festive);
  const phone = useMedia(BP.sm);
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const st = discord.status;
  const tone = st === 'ok' ? '' : st === 'error' || st === 'no-client-id' ? 'warn' : 'idle';
  const stText = st === 'ok' ? 'Presence connected · art follows what Claude Code is doing'
    : st === 'discord-not-found' ? 'Waiting for the Discord desktop app'
      : st === 'no-client-id' ? 'No Discord client id configured'
        : st === 'error' ? 'Presence error' + (discord.error ? ': ' + discord.error : '')
          : 'Connecting to Discord…';
  const showBody = !phone || open;
  return (
    <Panel
      span={12}
      className="sys-card sys-imgs"
      role="region"
      aria-labelledby="sys-imgs-h"
      title={<span id="sys-imgs-h">Discord images</span>}
      desc={<span className="disc-state"><span className={cx('dot', tone)} aria-hidden="true" /><span>{stText}</span></span>}
      actions={phone ? (
        <Btn size="sm" iconRight={open ? 'up' : 'down'} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide images' : 'Edit images'}
        </Btn>
      ) : null}
    >
      {showBody ? (
        <div className="disc-body" id={bodyId}>
          <p className="hint">
            Paste an <code>https://</code> link to a GIF or animated WebP, an art-asset key, or leave a slot empty for the
            built-in art — for Claude Code that’s an animated Clawd for each state (a state slot left empty uses your
            Claude Code image first, if you set one). Discord fetches the link, not {BRAND}, and anyone who can see your
            presence can see where it’s hosted. Avoid Discord attachment links, which expire.
          </p>
          <FestiveSwitch festive={fest.festive} busy={fest.busy} msg={fest.msg} onChange={fest.change} canEdit={canEdit} id={bodyId + '-festive'} />
          <DiscordImagesForm images={discord.images} idPrefix={bodyId + '-'} configPath={configPath} festive={fest.festive} />
        </div>
      ) : null}
    </Panel>
  );
}

// =============================================================================
// Log: one-line tail, expandable
// =============================================================================
function LogTail() {
  const lines = useLogs(true);
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const stick = useRef(true); // auto-follow unless the user scrolled up
  const boxId = useId();
  useEffect(() => {
    const el = boxRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines, open]);
  const last = lines.length ? lines[lines.length - 1] : null;
  return (
    <Panel span={12} flush className="sys-card sys-logp">
      <div className="logs">
        <Icon name="terminal" size={14} />
        <span className="nowrap logs-l">Server log</span>
        <span className={cx('last', last && last.level)} title={last ? last.text : undefined}>
          {last ? <><span className="lt">{clockTime(last.ts)}</span> {last.text}</> : 'no log lines yet'}
        </span>
        <Btn size="sm" iconRight={open ? 'up' : 'down'} aria-expanded={open} aria-controls={boxId} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide log' : 'Show log'}
        </Btn>
      </div>
      {open ? (
        <div
          id={boxId}
          className="logbox"
          ref={boxRef}
          role="log"
          aria-label="Server log"
          tabIndex={0}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {lines.length === 0
            ? <div className="ll">no log lines yet…</div>
            : lines.map((l, i) => (
              <div key={i} className={cx('ll', l.level || 'info')}>
                <span className="lt">{clockTime(l.ts)}</span>{l.text}
              </div>
            ))}
        </div>
      ) : null}
    </Panel>
  );
}

// =============================================================================
// The panel + section
// =============================================================================
export function SystemPanel({ data, gfx, theme, notify, thresholds, onStopped }) {
  let host = '127.0.0.1';
  try { if (window.location.hostname) host = window.location.hostname; } catch (_) {}
  const discord = data.discord || {};
  const ovr = useOverrides();
  const discordOn = ovr.get('discord', !!discord.enabled);
  // Observatory: one card each (Server · Integrations · Discord images · Server
  // log) laid on the section's 12-column grid; the old single "System" panel's
  // ctx (this machine · host · pid) now heads the Server card.
  return (
    <>
      <ServerColumn data={data} gfx={gfx} theme={theme} onStopped={onStopped} host={host} />
      <Integrations data={data} notify={notify} thresholds={thresholds} ovr={ovr} />
      {discordOn ? <DiscordImages discord={discord} configPath={homePath(data, 'config.json')}
        canEdit={!(data.access && (data.access.mode === 'phone' || data.access.readOnly))} /> : null}
      <LogTail />
    </>
  );
}

// A paired phone with edit rights (payload.access.edit): only what the server
// lets a phone change — updates and the display currency. Everything else in
// System stays on the PC.
export function PhoneSettings({ id, data }) {
  const { busy, note, upd, available, updText, onCheck, onInstall } = useUpdater(data);
  return (
    <Section id={id} title="Settings">
      <Panel span={12} title="From this phone" ctx="updates and display currency · everything else stays on your PC">
        <div className="sys-col sys-server">
          <dl className="kv caps">
            <dt>Version</dt>
            <dd>
              <span className="mono">v{data.version || '?'}</span>
              {available ? <Badge tone="accent" className="sys-upd">v{upd.latest} available</Badge> : null}
            </dd>
            <dt>Updates</dt>
            <dd className={cx('muted', upd.status === 'error' && 'sys-err')}>{updText}</dd>
          </dl>
          <div className="acts">
            {available && upd.installSupported ? (
              <Btn variant="primary" size="sm" icon="download" onClick={() => { if (!busy) onInstall(); }} aria-disabled={!!busy || undefined}>
                {busy === 'install' ? 'Updating…' : `Update to v${upd.latest}`}
              </Btn>
            ) : null}
            <Btn size="sm" icon="refresh" onClick={() => { if (!busy) onCheck(); }} aria-disabled={!!busy || undefined}>
              {busy === 'check' ? 'Checking…' : 'Check now'}
            </Btn>
          </div>
          <p className={cx('sys-note', note && note.tone)} role="status" aria-live="polite">{note ? note.text : ''}</p>
          {available && !upd.installSupported ? (
            <p className="hint">This copy of {BRAND} can’t update itself (it runs from source or a folder it can’t write to); update it on the PC.</p>
          ) : null}
          <div className="appearance">
            <CurrencySetting currency={data.currency} />
          </div>
        </div>
      </Panel>
    </Section>
  );
}

export default function System({ id, data, gfx, theme, notify, thresholds, onStopped }) {
  return (
    <Section id={id} title="System">
      <SystemPanel data={data} gfx={gfx} theme={theme} notify={notify} thresholds={thresholds} onStopped={onStopped} />
    </Section>
  );
}
