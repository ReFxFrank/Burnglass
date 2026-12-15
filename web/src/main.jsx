import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/space-grotesk'; // --font-display: big figures + display titles
import './styles.css';

import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { requestRefresh } from './lib.js';

// The pairing code must never linger in the address bar or history. The phone
// listener's pairing page strips #pair=… itself, but an ALREADY-paired phone
// that re-opens the QR link is served this app straight away (its cookie
// matches), so nothing else would; and the pairing page's redirect lands here
// with ?paired=1. Strip both before App reads location.hash (#mini routing),
// keeping any other hash route. The hashchange listener covers following the
// link while this page is open (only the fragment changes, no reload); it is
// registered before App's own, so App only ever sees the cleaned hash.
const PAIR_CODE_RE = /(?:^|[#&])pair=([A-Za-z0-9_-]{43})(?:&|$)/;
function stripPairingFromUrl(ev) {
  let code = null;
  try {
    const loc = window.location;
    const pairInHash = /(^|[#&])pair=/.test(loc.hash);
    const q = new URLSearchParams(loc.search);
    const pairedFlag = q.has('paired');
    if (!pairInHash && !pairedFlag) return;
    const m = PAIR_CODE_RE.exec(loc.hash);
    code = m ? m[1] : null;
    q.delete('paired');
    const qs = q.toString();
    const rest = loc.hash.replace(/^#/, '').split('&').filter((p) => p && !/^pair=/.test(p)).join('&');
    window.history.replaceState(null, '', loc.pathname + (qs ? '?' + qs : '') + (rest ? '#' + rest : ''));
  } catch (_) { /* a sandboxed / file: page — nothing to clean */ }
  // A link followed while this page is open may carry a NEW code (New code on
  // the PC unpaired this phone, and a backgrounded tab hasn't polled since).
  // Dropping it unused lost that scan: the next poll's 401 reloaded into the
  // pairing page with the code gone. So hand it to /pair first, as that page
  // does. At load it isn't needed — the server only serves this app to a
  // device whose cookie already matches the current code.
  if (ev && code) repairWith(code);
}
function repairWith(code) {
  fetch('/pair', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Burnglass': '1' },
    body: JSON.stringify({ code }),
  }).then((r) => {
    if (r.status === 204) requestRefresh(); // paired (again): fresh data with the new cookie
    // An old code, or too many tries: the server's own page says what to do
    // (a device that is still paired just gets this app back).
    else if (r.status === 401 || r.status === 429) window.location.replace('/');
    // Anything else (the PC's own dashboard has no /pair): nothing to do.
  }).catch(() => { /* offline: the next poll says so */ });
}
stripPairingFromUrl();
window.addEventListener('hashchange', stripPairingFromUrl);

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
