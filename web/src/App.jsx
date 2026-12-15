// =============================================================================
// App.jsx — the "Observatory" frame.
//   ≥1280 px:  | icon rail 68 | main (fluid, no cap) | Live panel (--insp-w) |
//   1024–1279: | icon rail | main |, the Live panel inline after the KPIs.
//   Rail:      brand mark (top), section icons with tooltips + active bar, the
//              alert count on Limits; Mini view, Stop and the signed-in
//              account's avatar at the bottom.
//   TopBar:    wordmark + version · h1 (active section) + crumb … account pill,
//              update pill, reach pill, live chip (<1280), Updated, theme.
//   Controls:  (.ctrlbar, first row of .content) period 7D…180D + Month select
//              + source chips.
//   <1024:     MobileHeader + sticky FilterBar; period / sources / menu open
//              bottom Sheets (no rail, top bar or controls bar).
//   Dashboard: sections in order, each from src/sections/<Name>.jsx:
//              Kpis, [Live inline], Spend, Limits, Breakdown, Activity, Meshy,
//              System, footer.
// App owns every piece of cross-section state (period, source filter, theme,
// graphics mode, notification permission) and hands it down as SectionProps.
// =============================================================================
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  BRAND, FORMER_BRAND, FORMER_BRANDS, exeName, startFileNames, launchInfo, homeNoticeDismissed, dismissHomeNotice, renameNoticeDismissed, dismissRenameNotice, noticeDismissed, dismissNotice, useSummary, makeColorMap, srcLabel, money, num, clockTime, hm,
  alertThresholds, readGraphicsMode, effectiveLite, applyGraphicsMode, useTheme, motionReduced,
  readSourceFilter, writeSourceFilter, readPeriod, writePeriod,
  fireAlertNotifications, requestAlertPermission, notifyPermission,
  estimatedIn, API_SOURCE, API_EST_TITLE, liveStatus, useMedia, BP,
} from './lib.js';
import { Icon, BrandMark, Wordmark } from './icons.jsx';
import { Btn, IconBtn, Pill, Sheet, StopButton, WarnBar, Empty, Swatch, Est, Seg, Panel, Section, Tip, cx } from './ui.jsx';
import { signedInLabel } from './accounts.jsx';
import { MiniOverview } from './mini.jsx';
import { integrationIssues, INTEGRATION_NAME, INTEGRATION_SETUP_FLAG } from './notices.js';

import Kpis from './sections/Kpis.jsx';
import Live from './sections/Live.jsx';
import Limits from './sections/Limits.jsx';
import Spend from './sections/Spend.jsx';
import Breakdown from './sections/Breakdown.jsx';
import Activity from './sections/Activity.jsx';
import Meshy from './sections/Meshy.jsx';
import System, { PhoneSettings } from './sections/System.jsx';

// Rail / menu navigation, in PAGE order (the active-section tracker walks it
// top to bottom). `id` is the DOM id each section renders on its
// <Section id={id}> root (App passes it in as the `id` prop). Items whose
// section is not on the page (e.g. Meshy when off) are hidden automatically.
const NAV = [
  { id: 'kpis', label: 'Overview', icon: 'overview' },
  { id: 'spend', label: 'Spend', icon: 'chart' },
  { id: 'limits', label: 'Limits & budget', icon: 'gauge' },
  { id: 'breakdown', label: 'Breakdown', icon: 'layers' },
  { id: 'activity', label: 'Activity', icon: 'clock' },
  { id: 'meshy', label: 'Meshy credits', icon: 'cube' },
  { id: 'system', label: 'System', icon: 'server' },
];
const NAV_IDS = NAV.map((n) => n.id);

function openMini() {
  window.open(window.location.pathname + '#mini', 'pulse-mini', 'width=340,height=760,popup=yes');
}

// Scroll a section into view under the sticky header (Overview = page top).
function goTo(id, e) {
  if (e) e.preventDefault();
  const behavior = motionReduced() ? 'auto' : 'smooth';
  if (id === NAV_IDS[0]) window.scrollTo({ top: 0, behavior });
  else {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior, block: 'start' });
  }
  try { window.history.replaceState(null, '', id === NAV_IDS[0] ? window.location.pathname + window.location.search : '#' + id); } catch (_) {}
}

// Which nav targets exist in the DOM (re-checked after every render).
function usePresentSections() {
  const [present, setPresent] = useState([]);
  useLayoutEffect(() => {
    const now = NAV_IDS.filter((id) => document.getElementById(id));
    if (now.join(',') !== present.join(',')) setPresent(now);
  });
  return present;
}

// Active section = the last one whose top has passed under the sticky header;
// the last section wins once the page is scrolled to the bottom.
function useActiveSection(present) {
  const [active, setActive] = useState(NAV_IDS[0]);
  useEffect(() => {
    let raf = 0;
    const compute = () => {
      raf = 0;
      let off = 60; // the top bar's height (--sticky-h follows the mobile filter bar <1024)
      try { off = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sticky-h')) || 60; } catch (_) {}
      off += 24;
      let cur = present[0] || NAV_IDS[0];
      for (const id of present) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= off) cur = id;
      }
      const doc = document.documentElement;
      if (present.length && window.innerHeight + window.scrollY >= doc.scrollHeight - 4 && window.scrollY > 0) cur = present[present.length - 1];
      setActive(cur);
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(compute); };
    compute();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => {
      window.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [present.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return active;
}

export default function App() {
  // Graphics mode — 'auto' detects software rendering; lite drops transitions.
  // Applied in the initializer so the very first paint is already correct.
  const [gfxMode, setGfxMode] = useState(() => {
    const m = readGraphicsMode();
    applyGraphicsMode(m);
    return m;
  });
  useEffect(() => { applyGraphicsMode(gfxMode); }, [gfxMode]);
  const liteActive = effectiveLite(gfxMode);
  const theme = useTheme();
  // ≥1280 px: the Live panel is the third column; below it renders inline
  // after the KPIs. ONE instance at a time (it owns the meters' recheck call).
  const wide = useMedia(BP.wide);

  // Source filter — [] = all sources. Persisted; scopes the payload server-side.
  const [srcFilter, setSrcFilter] = useState(readSourceFilter);
  const { data, error } = useSummary(10000, srcFilter);
  const [periodKey, setPeriodKeyState] = useState(readPeriod);
  const [stopped, setStopped] = useState(false);
  const [sheet, setSheet] = useState(null); // 'menu' | 'period' | 'sources' | null
  const [notifyState, setNotifyState] = useState(notifyPermission);

  // #mini — the compact side overview (narrow docked window / tray popup).
  const [route, setRoute] = useState(() => window.location.hash);
  useEffect(() => {
    const onHash = () => setRoute(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const miniView = route === '#mini';

  useEffect(() => {
    if (!miniView) document.title = BRAND + ' — usage';
  }, [miniView]);

  function updateFilter(next) {
    setSrcFilter(next);
    writeSourceFilter(next);
  }
  function setPeriodKey(k) {
    setPeriodKeyState(k);
    writePeriod(k);
  }

  const colorMap = useMemo(() => makeColorMap(data?.allSources), [data?.allSources]);
  const periods = data?.periods || [];
  const period = periods.find((p) => p.key === periodKey) || periods.find((p) => p.key === 'last30') || periods[0];
  const thresholds = alertThresholds(data);

  // Limit/anomaly alerts → desktop notifications (de-duplicated per reset cycle in lib).
  const alerts = data?.alerts || [];
  const alertSig = alerts.map((a) => a.key + a.threshold + a.resetsAt).join(',');
  useEffect(() => {
    if (data && !miniView) fireAlertNotifications(alerts);
  }, [alertSig, miniView, !!data]); // eslint-disable-line react-hooks/exhaustive-deps
  const notify = {
    permission: notifyState,
    request: async () => {
      try { await requestAlertPermission(); } catch (_) {}
      setNotifyState(notifyPermission());
      setTimeout(() => setNotifyState(notifyPermission()), 400); // callback-style browsers
    },
  };

  const present = usePresentSections();
  const active = useActiveSection(present);

  // Deep link (#system etc.) — jump once the first payload has rendered.
  const [jumped, setJumped] = useState(false);
  useEffect(() => {
    if (jumped || !data || miniView) return;
    setJumped(true);
    const h = window.location.hash.slice(1);
    if (h && NAV_IDS.includes(h)) requestAnimationFrame(() => { const el = document.getElementById(h); if (el) el.scrollIntoView({ block: 'start' }); });
  }, [data, jumped, miniView]);

  if (stopped) {
    const run = launchInfo(data);
    return (
      <PageState icon="power" title={`${BRAND} is stopped`}>
        {run.shortcuts ? (
          <>
            This page can’t restart a stopped server. To start {BRAND} again, double-click <code>{run.file}</code> or
            your “{BRAND}” Desktop / Start Menu shortcut (create the shortcuts once with <code>{run.cmd} --install-shortcuts</code>).
          </>
        ) : (
          <>
            This page can’t restart a stopped server. To start {BRAND} again, run <code>{run.cmd}</code>{' '}
            {run.source ? <>in the {BRAND} folder</> : <>from the folder it is in</>}.
          </>
        )}
      </PageState>
    );
  }
  if (!data) {
    return error ? (
      <PageState icon="alert" tone="warn" title="Can’t reach the server">
        {/* No payload yet, so the running file's name is unknown: an upgraded
            install keeps its old name (burnglass.exe / pulse.exe). */}
        Is the {BRAND} server running? Start it by double-clicking{' '}
        {startFileNames(data).map((n, i, all) => (
          <span key={n}>{i ? (i === all.length - 1 ? ' or ' : ', ') : ''}<code>{n}</code></span>
        ))}
        {startFileNames(data).length > 1 ? ' (an upgraded install keeps its old file name)' : ''}
        {' '}(or <code>node server.js</code> from source).
        <span className="paths" style={{ display: 'block', marginTop: 8 }}>{error}</span>
      </PageState>
    ) : (
      <PageState icon="brand" title="Reading your Claude Code history…">
        The first read can take a few seconds on a large history.
      </PageState>
    );
  }
  if (miniView) return <MiniOverview data={data} />;

  const gfx = { mode: gfxMode, lite: liteActive, set: setGfxMode };
  const onStopped = () => setStopped(true);
  // A paired phone (payload.access.readOnly): the whole page is view-only —
  // no System section, no Stop, no set/recheck controls (sections read it).
  // phone: any paired phone (access.mode 'phone'); a phone given edit rights
  // on the PC (access.edit) may change budgets, plans, accounts, currency and
  // install updates — never Stop, keys or integrations (the server enforces it).
  const viewOnly = !!(data.access && data.access.readOnly);
  const phone = !!(data.access && data.access.mode === 'phone');
  const phoneEdit = phone && !!data.access.edit;
  // error: useSummary's error (the last poll failed) — Live shows "Offline".
  const sectionProps = {
    data, period, colorMap, srcFilter, thresholds, notify, gfx, theme, onStopped, onPeriod: setPeriodKey, viewOnly, phone, error,
  };
  const systemSection = phone ? (phoneEdit ? <PhoneSettings id="system" data={data} /> : null) : <System id="system" {...sectionProps} />;
  const activeLabel = (NAV.find((n) => n.id === active) || NAV[0]).label;
  const allSrc = data.allSources || [];
  const srcSummary = sourceSummary(srcFilter, allSrc, data.sourceMeta);
  const liveInline = wide ? null : <Live id="live" inline {...sectionProps} />;

  return (
    <>
      <div className={cx('app', wide && 'has-insp')}>
        <Rail data={data} present={present} active={active} onStopped={onStopped} phone={phone} />
        <main className="main">
          <TopBar data={data} error={error} title={activeLabel} period={period} srcSummary={srcSummary} theme={theme} />
          <MobileHeader
            data={data}
            error={error}
            period={period}
            srcSummary={srcSummary}
            multiSource={allSrc.length >= 2}
            onOpen={setSheet}
          />
          <div className="content">
            {periods.length > 0 && (
              <ControlsBar
                data={data}
                periods={periods}
                period={period}
                onPeriod={setPeriodKey}
                srcFilter={srcFilter}
                onFilter={updateFilter}
                colorMap={colorMap}
              />
            )}
            {error && (viewOnly ? (
              // A phone can't start the PC's server; say what is likely wrong instead.
              <WarnBar>
                Can’t reach your PC right now. Phone access may have been turned off, or the PC is asleep or off the
                network. Showing data from {clockTime(data.generatedAt)}; retrying every 10 s.
              </WarnBar>
            ) : (
              <WarnBar>
                Server unreachable ({error}), showing data from {clockTime(data.generatedAt)}. Retrying every 10 s — if you
                stopped it, {launchInfo(data).shortcuts
                  ? <>double-click <code>{exeName(data)}</code></>
                  : <>run <code>{launchInfo(data).cmd}</code></>} to start it again.
              </WarnBar>
            ))}
            {data.selfCheck && !data.selfCheck.ok && (
              <WarnBar tone="crit">Internal self-check: {(data.selfCheck.issues || []).join('; ')}</WarnBar>
            )}
            {viewOnly ? (
              <WarnBar tone="info">
                View only. You’re looking at your PC’s {BRAND} from this device; settings and controls stay on the PC.
              </WarnBar>
            ) : phoneEdit ? (
              <WarnBar tone="info">
                You can change budgets, plan costs, Claude accounts and the display currency from this phone, and install
                updates. Everything else stays on the PC.
              </WarnBar>
            ) : <HomeNotices data={data} />}
            {data.hasData ? (
              <>
                <Kpis id="kpis" {...sectionProps} />
                {liveInline}
                <Spend id="spend" {...sectionProps} />
                <Limits id="limits" {...sectionProps} />
                <Breakdown id="breakdown" {...sectionProps} />
                <Activity id="activity" {...sectionProps} />
                <Meshy id="meshy" {...sectionProps} />
                {systemSection}
              </>
            ) : (
              <>
                <Section id="kpis">
                  <Panel>
                    <Empty icon="chart" title="No usage recorded yet">
                      {BRAND} is watching your Claude Code and Codex folders. Run a session and it appears here within
                      10 seconds.
                      <span className="paths" style={{ display: 'block', marginTop: 10 }}>{data.claudeDir}</span>
                    </Empty>
                  </Panel>
                </Section>
                {/* Meshy has no local logs, so it can have plenty to show on a
                    machine with no Claude/Codex history; the server must stay
                    controllable even with no data. Live keeps the alerts and
                    the account meters. */}
                {liveInline}
                <Limits id="limits" {...sectionProps} />
                <Meshy id="meshy" {...sectionProps} />
                {systemSection}
              </>
            )}
            <Footer data={data} />
          </div>
        </main>
        {wide ? (
          <aside className="insp" aria-label="Live">
            <Live id="live" {...sectionProps} />
          </aside>
        ) : null}
      </div>

      {/* phone / tablet sheets (<1024 px) */}
      <Sheet open={sheet === 'period'} onClose={() => setSheet(null)} title="Period">
        <PeriodList periods={periods} value={period?.key} onChange={(k) => { setPeriodKey(k); setSheet(null); }} />
      </Sheet>
      <Sheet
        open={sheet === 'sources'}
        onClose={() => setSheet(null)}
        title="Sources"
        footer={(
          <>
            <Btn onClick={() => updateFilter([])} disabled={!srcFilter.length}>Select all</Btn>
            <Btn variant="primary" onClick={() => setSheet(null)}>Done</Btn>
          </>
        )}
      >
        <SourceList all={allSrc} filter={srcFilter} onChange={updateFilter} colorMap={colorMap} period={period} data={data} noOnly />
      </Sheet>
      <Sheet open={sheet === 'menu'} onClose={() => setSheet(null)} title={BRAND}>
        <nav className="menu-nav" aria-label="Sections">
          {NAV.filter((n) => present.includes(n.id)).map((n) => (
            <a
              key={n.id}
              href={'#' + n.id}
              className={active === n.id ? 'on' : undefined}
              aria-current={active === n.id ? 'location' : undefined}
              onClick={(e) => { e.preventDefault(); setSheet(null); requestAnimationFrame(() => goTo(n.id)); }}
            >
              <Icon name={n.icon} />{n.label}
              {n.id === 'limits' && alerts.length > 0 ? <span className="count">{alerts.length}</span> : null}
            </a>
          ))}
        </nav>
        <div className="sheet-sec">
          <div className="rail-h">Theme</div>
          <Seg
            className="block"
            label="Theme"
            value={theme.pref}
            onChange={theme.set}
            options={[{ value: 'system', label: 'System', icon: 'monitor' }, { value: 'dark', label: 'Dark', icon: 'moon' }, { value: 'light', label: 'Light', icon: 'sun' }]}
          />
        </div>
        <div className="sheet-sec">
          <AllTime data={data} />
          {data.reach && (data.reach.downloads != null || data.reach.stars != null) && <ReachPill reach={data.reach} />}
        </div>
        <div className="sheet-sec">
          <div className="sheet-row">
            <Btn icon="mini" onClick={() => { setSheet(null); openMini(); }}>Mini view</Btn>
            {phone ? null : <StopButton onStopped={onStopped} size="" />}
          </div>
        </div>
      </Sheet>
    </>
  );
}

// ---- rename / home notices (page-level) ---------------------------------------------
// payload.rename = {from, at}: the one-time "Burnglass is now Nightglass" notice
// (the server writes its marker on the first Nightglass start of an existing
// home and reports it for 14 days; a fresh install reports nothing). Dismissal
// is stored under pulse-rename-notice. Never shown on a paired phone.
// payload.homeMigration: the one-time ~/.pulse → ~/.burnglass copy. A success
// shows a dismissible notice for two weeks; a failure (the server keeps
// running on the old folder and retries next start) shows until it heals.
// payload.integrations: Claude Code's status line / effort hook pointing at an
// exe that no longer exists — Nightglass never edits ~/.claude, so it says so.
// ONE bar per missing file (the documented effort hook is registered under two
// hook events, so the payload repeats it; notices.integrationIssues groups
// them), each dismissible: its signature is stored under
// pulse-dismissed-notices, so a dismissed issue stays hidden on reload while a
// different one still shows. The System panel keeps listing it "(missing)".
const HOME_NOTICE_MS = 14 * 86400000;
const PULSE_NAME = FORMER_BRANDS[1]; // the pre-2.0 name, for the ~/.pulse copy notices
function HomeNotices({ data }) {
  const mig = data.homeMigration;
  const ren = data.rename;
  const phoneView = !!(data.access && data.access.mode === 'phone');
  const [hidden, setHidden] = useState(null); // the `at` dismissed this session
  const [hiddenRename, setHiddenRename] = useState(null);
  const [hiddenSigs, setHiddenSigs] = useState(() => new Set()); // issues dismissed this session
  const bars = [];
  if (!phoneView && ren && ren.at && Date.now() - ren.at < HOME_NOTICE_MS
    && hiddenRename !== ren.at && !renameNoticeDismissed(ren.at)) {
    bars.push(
      <WarnBar
        key="rename"
        tone="info"
        action={<Btn size="sm" variant="ghost" onClick={() => { dismissRenameNotice(ren.at); setHiddenRename(ren.at); }}>Dismiss</Btn>}
      >
        {ren.from || FORMER_BRAND} is now {BRAND}. Same data folder, same settings — nothing moved.
      </WarnBar>,
    );
  }
  if (mig && mig.status === 'failed') {
    bars.push(
      <WarnBar key="mig-failed">
        {BRAND} couldn’t copy your {PULSE_NAME} settings into its own folder{mig.error ? <> ({mig.error})</> : null}. It keeps
        using <code>{mig.from}</code> for now and tries again at the next start. Nothing was lost.
      </WarnBar>,
    );
  } else if (mig && mig.status === 'migrated' && mig.at && Date.now() - mig.at < HOME_NOTICE_MS
    && hidden !== mig.at && !homeNoticeDismissed(mig.at)) {
    bars.push(
      <WarnBar
        key="mig"
        tone="info"
        action={<Btn size="sm" variant="ghost" onClick={() => { dismissHomeNotice(mig.at); setHidden(mig.at); }}>Dismiss</Btn>}
      >
        {PULSE_NAME} is now {BRAND}. Your settings and history were copied from <code>{mig.from}</code> to{' '}
        <code>{data.home}</code>. The old folder stays as a backup and is never deleted.
      </WarnBar>,
    );
  }
  // `node server.js` from source, the exe's own name (./name on Linux/macOS)
  // when packaged — the same command the server's log line prints.
  const cmd = launchInfo(data).cmd;
  for (const issue of integrationIssues(data.integrations)) {
    if (hiddenSigs.has(issue.sig) || noticeDismissed(issue.sig)) continue;
    const kinds = issue.kinds.filter((k) => INTEGRATION_SETUP_FLAG[k]);
    if (!kinds.length) continue;
    const what = kinds.map((k) => INTEGRATION_NAME[k]).join(' and ');
    const dismiss = () => {
      dismissNotice(issue.sig);
      setHiddenSigs((cur) => new Set(cur).add(issue.sig));
    };
    bars.push(
      <WarnBar
        key={issue.sig}
        action={<Btn size="sm" variant="ghost" onClick={dismiss} aria-label={`Dismiss the ${what} notice`}>Dismiss</Btn>}
      >
        Claude Code’s {what} {kinds.length > 1 ? 'run' : 'runs'} <code>{issue.target}</code>, which no longer exists. Run{' '}
        {kinds.map((k, n) => (
          // the flag never splits at its "--" (a line break lands on a space)
          <span key={k}>{n ? ' and ' : null}<code>{cmd} <span className="nowrap">{INTEGRATION_SETUP_FLAG[k]}</span></code></span>
        ))}{' '}
        and paste the {kinds.length > 1 ? 'commands they print' : 'command it prints'} into Claude Code’s settings.json
        ({BRAND} never edits it for you).
      </WarnBar>,
    );
  }
  return bars.length ? <>{bars}</> : null;
}

// ---- brand sub-line (top bar + mobile header) ----------------------------------------
// "v2.0.0" / "v2.0.0 · updated 12:02". The parts WRAP instead of being cut: an
// ellipsis on a pre-release like v2.0.0-rc.1 removed exactly the part that
// tells one build from another. The "·" separators are drawn in CSS and
// clipped when a part starts a line (styles.css .bs).
function BrandSub({ version, children }) {
  return (
    <div className="brand-sub" title={version ? `${BRAND} v${version} — Every agent, under one glass` : undefined}>
      <span className="bs">{children}</span>
    </div>
  );
}

// First character of an account label, for the avatar circles.
function initialOf(label) {
  const ch = Array.from(String(label || '').trim())[0];
  return ch ? ch.toUpperCase() : '?';
}

// ---- icon rail (≥1024) -----------------------------------------------------------------
// Brand mark (back to top) · one 40×40 icon link per section on the page, a
// tooltip to the right, the active one on --panel-3 with a 3 px accent bar on the
// rail's edge; the alert count as a small amber badge on Limits. Bottom: Mini
// view, Stop (never on a phone) and the signed-in Claude account's avatar.
function Rail({ data, present, active, onStopped, phone }) {
  const alertsN = (data.alerts || []).length;
  const acct = signedInLabel(data);
  return (
    <nav className="rail" aria-label="Sections">
      <div className="rail-in">
        <Tip content={`${BRAND} — back to the top`} side="right">
          <a className="rail-mark" href="#kpis" aria-label={`${BRAND}, back to the top`} onClick={(e) => goTo('kpis', e)}>
            <BrandMark size={34} />
          </a>
        </Tip>
        <div className="rnav">
          {NAV.filter((n) => present.includes(n.id)).map((n) => {
            const badge = n.id === 'limits' && alertsN > 0;
            const name = badge ? `${n.label}, ${alertsN} active alert${alertsN === 1 ? '' : 's'}` : n.label;
            return (
              <Tip key={n.id} content={name} side="right">
                <a
                  href={'#' + n.id}
                  className={active === n.id ? 'on' : undefined}
                  aria-current={active === n.id ? 'location' : undefined}
                  aria-label={name}
                  onClick={(e) => goTo(n.id, e)}
                >
                  <Icon name={n.icon} size={20} />
                  {badge ? <span className="count" aria-hidden="true">{alertsN}</span> : null}
                </a>
              </Tip>
            );
          })}
        </div>
        <div className="rail-foot">
          <Tip content="Mini view — the compact side view (limits, resets, spend at a glance)" side="right">
            <button type="button" className="rbtn" aria-label="Open the mini view" onClick={openMini}>
              <Icon name="mini" size={20} />
            </button>
          </Tip>
          {phone ? null : <StopButton variant="rail" onStopped={onStopped} />}
          {acct ? (
            <Tip content={`Signed in: ${acct}`} side="right">
              <a className="avatar" href="#limits" aria-label={`Signed in to Claude Code as ${acct} — see Limits & budget`} onClick={(e) => goTo('limits', e)}>
                {initialOf(acct)}
              </a>
            </Tip>
          ) : null}
        </div>
      </div>
    </nav>
  );
}

function AllTime({ data }) {
  const t = data.totals || {};
  return (
    <div className="alltime">
      All time <b>{money(t.cost)}</b>{data.sourceFilter && data.sourceFilter.length ? <span> · selected</span> : null}<br />
      {num(t.messages)} msgs · {num(t.sessions)} sessions
    </div>
  );
}

// Single-choice period list (radiogroup, roving focus, arrow keys) — the
// mobile Period sheet.
function PeriodList({ periods, value, onChange, labelledBy }) {
  const rolling = periods.filter((p) => p.key.startsWith('last'));
  const months = periods.filter((p) => !p.key.startsWith('last'));
  const order = [...rolling, ...months];
  const cur = order.findIndex((p) => p.key === value);
  function onKey(e, i) {
    let n = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = (i + 1) % order.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') n = (i - 1 + order.length) % order.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = order.length - 1;
    if (n == null) return;
    e.preventDefault();
    onChange(order[n].key);
    const el = e.currentTarget.parentElement && e.currentTarget.parentElement.querySelector(`[data-pk="${order[n].key}"]`);
    if (el) el.focus();
  }
  const opt = (p) => {
    const i = order.indexOf(p);
    const on = p.key === value;
    return (
      <button
        key={p.key}
        type="button"
        role="radio"
        aria-checked={on}
        data-pk={p.key}
        tabIndex={on || (cur < 0 && i === 0) ? 0 : -1}
        className={cx('opt', on && 'on')}
        onClick={() => onChange(p.key)}
        onKeyDown={(e) => onKey(e, i)}
      >
        <span className="radio" aria-hidden="true" />
        <span className="lbl">{p.label}</span>
        <span className="amt">{money(p.cost)}</span>
      </button>
    );
  };
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : 'Period'}>
      {rolling.map(opt)}
      {months.length > 0 && <div className="rail-sub" role="presentation">Calendar months</div>}
      {months.map(opt)}
    </div>
  );
}

// Source filter semantics, shared by the controls bar's chips and the mobile
// Sources sheet: [] = all; selecting every source resets to []; the last
// checked source can't be unchecked (an empty selection would silently mean
// "all" again); "only" keeps one.
function sourceToggler(all, filter, onChange) {
  const set = new Set(filter);
  const allOn = set.size === 0;
  const isOn = (s) => allOn || set.has(s);
  const inOrder = (xs) => all.filter((s) => xs.has(s));
  function toggle(s) {
    const cur = allOn ? new Set(all) : new Set(set);
    if (cur.has(s)) {
      if (cur.size === 1) return;
      cur.delete(s);
    } else cur.add(s);
    onChange(cur.size === all.length ? [] : inOrder(cur));
  }
  function only(s) {
    onChange(all.length <= 1 ? [] : [s]);
  }
  return { isOn, toggle, only };
}
// The amount shown beside a source: its cost in the selected period.
function sourceAmount(s, on, period) {
  const row = period && period.bySource ? period.bySource[s] : null;
  return row ? money(row.cost) : (on ? money(0) : '—');
}

// Multi-select source list (the mobile Sources sheet).
function SourceList({ all, filter, onChange, colorMap, period, data, labelledBy, noOnly }) {
  const { isOn, toggle, only } = sourceToggler(all, filter, onChange);
  return (
    <div role="group" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : 'Sources'}>
      {all.map((s) => {
        const on = isOn(s);
        const label = srcLabel(s, data.sourceMeta);
        return (
          <div className={cx('srcrow', !noOnly && 'can-only')} key={s}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              className={cx('opt', on && 'on')}
              onClick={() => toggle(s)}
              title={s !== label ? s : undefined}
            >
              <span className={cx('cbox', on && 'on')} aria-hidden="true"><Icon name="check" size={12} /></span>
              <Swatch color={colorMap.get(s)} />
              <span className="lbl">{label}</span>
              {estimatedIn(s, data, period) && <Est title={s === API_SOURCE ? API_EST_TITLE : undefined} />}
              <span className="amt">{sourceAmount(s, on, period)}</span>
            </button>
            {!noOnly && (
              <button type="button" className="only" tabIndex={-1} onClick={() => only(s)} title={`Show only ${label}`}>only</button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function sourceSummary(filter, all, meta) {
  if (!all.length) return 'No sources';
  if (!filter.length) return all.length === 1 ? srcLabel(all[0], meta) : `All ${all.length} sources`;
  if (filter.length === 1) return srcLabel(filter[0], meta);
  return `${filter.length} of ${all.length} sources`;
}

// ---- controls bar (≥1024, first row of .content) ----------------------------------------
// Period: the rolling windows as a segmented 7D 14D 30D 90D 180D (payload order),
// the calendar months in a native <select> ("Month" while a rolling window is
// on). Sources: one toggle chip each — swatch, label, the period amount, Est.
function ControlsBar({ data, periods, period, onPeriod, srcFilter, onFilter, colorMap }) {
  const rolling = periods.filter((p) => /^last\d+$/.test(p.key));
  const months = periods.filter((p) => !/^last\d+$/.test(p.key));
  const monthOn = !!(period && months.some((m) => m.key === period.key));
  const allSrc = data.allSources || [];
  return (
    <div className="ctrlbar">
      <div className="cb-time">
        {rolling.length > 0 && (
          <Seg
            className="mono"
            label="Rolling period"
            value={period ? period.key : null}
            onChange={onPeriod}
            options={rolling.map((p) => ({ value: p.key, label: p.key.replace(/^last(\d+)$/, '$1D'), title: `${p.label} · ${money(p.cost)}` }))}
          />
        )}
        {months.length > 0 && (
          <span className={cx('selectw', monthOn && 'on')}>
            <select
              aria-label="Calendar month"
              value={monthOn ? period.key : ''}
              onChange={(e) => { if (e.target.value) onPeriod(e.target.value); }}
            >
              <option value="" disabled>Month</option>
              {months.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
            <Icon name="down" size={14} />
          </span>
        )}
      </div>
      {allSrc.length >= 2 ? (
        <SourceChips all={allSrc} filter={srcFilter} onChange={onFilter} colorMap={colorMap} period={period} data={data} />
      ) : allSrc.length === 1 ? (
        <div className="chips" role="group" aria-label="Source">
          <span className="chip">
            <span className="chip-b" aria-disabled="true">
              <Swatch color={colorMap.get(allSrc[0])} />
              <span className="lbl">{srcLabel(allSrc[0], data.sourceMeta)}</span>
              {estimatedIn(allSrc[0], data, period) && <Est title={allSrc[0] === API_SOURCE ? API_EST_TITLE : undefined} />}
              <span className="amt">{sourceAmount(allSrc[0], true, period)}</span>
            </span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

// Source chips: role="checkbox" toggles; double-click (or the hover "only"
// button) keeps just that source; "Select all" returns to every source.
function SourceChips({ all, filter, onChange, colorMap, period, data }) {
  const { isOn, toggle, only } = sourceToggler(all, filter, onChange);
  return (
    <div className="chips" role="group" aria-label="Sources">
      {all.map((s) => {
        const on = isOn(s);
        const label = srcLabel(s, data.sourceMeta);
        return (
          <span className="chip can-only" key={s}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              className="chip-b"
              onClick={() => toggle(s)}
              onDoubleClick={() => only(s)}
              title={(s !== label ? s + ' — ' : '') + 'double-click to show only this source'}
            >
              <Swatch color={colorMap.get(s)} />
              <span className="lbl">{label}</span>
              {estimatedIn(s, data, period) && <Est title={s === API_SOURCE ? API_EST_TITLE : undefined} />}
              <span className="amt">{sourceAmount(s, on, period)}</span>
            </button>
            <button type="button" className="only" tabIndex={-1} onClick={() => only(s)} title={`Show only ${label}`}>only</button>
          </span>
        );
      })}
      {filter.length > 0 && <button type="button" className="cb-all" onClick={() => onChange([])}>Select all</button>}
    </div>
  );
}

// ---- live status (lib.liveStatus: one reading for the chip, the header and Live) ----------
function LiveText({ s }) {
  return (
    <>
      <b>{s.head}</b>
      {s.parts.map((p, i) => <span key={i}> · {p}</span>)}
      {s.latest ? <span className={s.stale ? 'warnc' : 'muted'}> · {s.latest}</span> : null}
    </>
  );
}
const liveTitle = (s) => [s.head, ...s.parts, s.latest].filter(Boolean).join(' · ');

// ---- top bar (≥1024) -----------------------------------------------------------------------
function TopBar({ data, error, title, period, srcSummary, theme }) {
  const s = liveStatus(data, error);
  const upd = data.update || {};
  const acct = signedInLabel(data);
  return (
    <header className="topbar">
      <div className="tb-brand">
        <Wordmark label={BRAND} cap={10.5} />
        <BrandSub version={data.version}>
          <span className="bs-it">v{data.version}</span>
        </BrandSub>
      </div>
      <span className="vsep" aria-hidden="true" />
      <div className="tb-title">
        <h1>{title}</h1>
        <span className="crumb">
          <b>{period ? period.label : '—'}</b>
          {(data.allSources || []).length ? <> · {srcSummary}</> : null}
        </span>
      </div>
      <div className="tb-sp" />
      <div className="tb-actions">
        {acct ? (
          <Pill className="tb-acct" href="#limits" title="The Claude account signed in to Claude Code now — limits, tray, strip and status line follow it">
            <span className="avatar-s" aria-hidden="true">{initialOf(acct)}</span>
            <span className="lt">{acct}</span>
          </Pill>
        ) : null}
        {/* Points at System, which a view-only phone doesn't have. */}
        {upd.status === 'available' && !(data.access && data.access.readOnly) && (
          <Pill tone="accent" icon="arrowup" href="#system" title="Update available — see System">v{upd.latest} available</Pill>
        )}
        {data.reach && (data.reach.downloads != null || data.reach.stars != null) && <ReachPill reach={data.reach} className="reach" />}
        <span className="live" title={liveTitle(s)}>
          <span className={cx('dot', s.tone === 'warn' ? 'warn' : !s.active && 'idle')} aria-hidden="true" />
          <span className="lt"><b>{s.word}</b></span>
        </span>
        <div className="tb-meta" title="Refreshes every 10 seconds">
          <span className="tb-ref">Updated </span>
          <b key={data.generatedAt} className="tick-flash">{clockTime(data.generatedAt)}</b>
        </div>
        <ThemeToggle theme={theme} />
      </div>
    </header>
  );
}

function ReachPill({ reach, className }) {
  const bits = [];
  if (reach.downloads != null) bits.push(num(reach.downloads) + ' downloads');
  if (reach.stars != null) bits.push(num(reach.stars) + ' stars');
  return (
    <Pill
      className={className}
      href={`https://github.com/${reach.repo}`}
      target="_blank"
      rel="noreferrer"
      title={`${BRAND}'s public GitHub reach: ${bits.join(' · ')}. Public counts only — nothing about you leaves this machine.`}
    >
      {reach.downloads != null && <><Icon name="arrowdown" size={12} /><b>{num(reach.downloads)}</b></>}
      {reach.stars != null && <><Icon name="star" size={12} /><b>{num(reach.stars)}</b></>}
    </Pill>
  );
}

function ThemeToggle({ theme }) {
  const dark = theme.effective === 'dark';
  const label = `Theme: ${dark ? 'dark' : 'light'}${theme.pref === 'system' ? ' (system)' : ''} — switch to ${dark ? 'light' : 'dark'}`;
  return <IconBtn icon={dark ? 'moon' : 'sun'} label={label} onClick={() => theme.set(dark ? 'light' : 'dark')} />;
}

// ---- mobile header + filter bar (<1024) ------------------------------------------------------
function MobileHeader({ data, error, period, srcSummary, multiSource, onOpen }) {
  const s = liveStatus(data, error);
  const upd = data.update || {};
  return (
    <>
      <header className="mhead">
        <div className="mh-row">
          <BrandMark size={30} />
          <div className="mh-brand">
            <h1 className="brand-name"><Wordmark label={BRAND} /></h1>
            <BrandSub version={data.version}>
              <span className="bs-it">v{data.version}</span>
              <span className="bs-it">updated {hm(data.generatedAt)}</span>
            </BrandSub>
          </div>
          <span className="sp" />
          {upd.status === 'available' && !(data.access && data.access.readOnly) && (
            <Pill tone="accent" icon="arrowup" href="#system" title={`v${upd.latest} available — see System`}>v{upd.latest}</Pill>
          )}
          <IconBtn icon="mini" label="Open the mini view" onClick={openMini} />
          <IconBtn icon="menu" label="Menu" aria-haspopup="dialog" onClick={() => onOpen('menu')} />
        </div>
        <div className="mh-status">
          <span className={cx('dot', s.tone === 'warn' ? 'warn' : !s.active && 'idle')} aria-hidden="true" />
          <span className="t"><LiveText s={s} /></span>
        </div>
      </header>
      <div className={cx('mfilters', !multiSource && 'one')}>
        <button type="button" className="fbtn" aria-haspopup="dialog" onClick={() => onOpen('period')} disabled={!period}>
          <span className="l">Period{period ? ' · ' + money(period.cost) : ''}</span>
          <span className="v">{period ? period.label : '—'}</span>
          <Icon name="down" size={14} />
        </button>
        {multiSource && (
          <button type="button" className="fbtn" aria-haspopup="dialog" onClick={() => onOpen('sources')}>
            <span className="l">Sources</span>
            <span className="v">{srcSummary}</span>
            <Icon name="down" size={14} />
          </button>
        )}
      </div>
    </>
  );
}

// ---- footer ------------------------------------------------------------------------------------
function Footer({ data }) {
  const sessionFiles = (data.fileCount || 0) - (data.codexFileCount || 0);
  // "Never leaves this machine" stops being true once phone access is on (and
  // is wrong on the phone itself): say where the data lives and who can view it.
  const viewOnly = !!(data.access && data.access.mode === 'phone'); // on a phone (view-only or edit)
  const phoneOn = !!(data.phone && data.phone.enabled);
  const logs = <>logs (<code>~/.claude</code>, <code>~/.codex</code>, …) read-only</>;
  return (
    <footer className="foot">
      <div>
        <p>
          <b>Costs are estimates</b> at each provider’s API list prices (or the cost an agent recorded itself). On a Pro,
          Max, Ultra or ChatGPT plan they show relative usage, not a bill.{' '}
          {viewOnly ? (
            <>
              {BRAND} runs on your PC and reads your agents’ {logs}. Usage data stays on your PC; paired phones on your
              home network, like this one, can view it.
            </>
          ) : phoneOn ? (
            <>
              {BRAND} runs on this machine and reads your agents’ {logs}. Usage data stays on it; phones you paired on
              your home network can view it.
            </>
          ) : (
            <>{BRAND} runs on this machine and reads your agents’ {logs}. Usage data never leaves it.</>
          )}
        </p>
        <p>
          <b>Network:</b> a GitHub version check and public download/star counts (turn both off with{' '}
          <code>--no-update-check</code>). Opt-in only: api.anthropic.com and chatgpt.com meters with the logins those
          tools already saved, api.anthropic.com’s organization usage reports with an Admin key you paste, and api.meshy.ai with your key. Discord presence uses the desktop app’s local socket.
        </p>
        <div className="paths">
          reading {data.claudeDir} · {num(sessionFiles)} session file{sessionFiles === 1 ? '' : 's'}
          {data.hasCodex ? <> + {data.codexDir} · {num(data.codexFileCount)} codex file{data.codexFileCount === 1 ? '' : 's'}</> : null}
        </div>
      </div>
      <div className="foot-r">
        <span className="foot-brand"><BrandMark size={18} />{BRAND} v{data.version}</span>
        {data.reach && (data.reach.downloads != null || data.reach.stars != null) && (
          <>
            <br />
            <a href={`https://github.com/${data.reach.repo}`} target="_blank" rel="noreferrer">
              {data.reach.downloads != null && <><Icon name="arrowdown" size={12} />{num(data.reach.downloads)}</>}
              {data.reach.stars != null && <><Icon name="star" size={12} />{num(data.reach.stars)}</>}
            </a>
          </>
        )}
      </div>
    </footer>
  );
}

// ---- whole-page states (no payload yet / stopped) -------------------------------------------------
// icon="brand" shows the Nightglass mark (loading); any other icon sits in a
// neutral tile, or an amber one with tone="warn" (the server can't be reached).
function PageState({ icon, tone, title, children }) {
  return (
    <div className="boot">
      <div className="boot-in">
        {icon === 'brand'
          ? <BrandMark size={40} />
          : <span className={cx('state-ic', tone)} aria-hidden="true"><Icon name={icon} /></span>}
        <h2>{title}</h2>
        <p className="hint">{children}</p>
      </div>
    </div>
  );
}
