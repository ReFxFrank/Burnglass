// phone.jsx — Phone access pairing (System → Integrations → Phone access).
//
//   <QrCode text size label />   an SVG QR code (qrcode-generator, EC level M),
//                                drawn from its module matrix — no injected
//                                markup; dark-on-light in every theme.
//   <PhonePairing data phone pairing busy onNewCode onHide />
//                                QR for the chosen address + the plain address
//                                + "Copy pairing link" + "New code" + "Hide code"
//                                + a firewall tip. System renders it in its own
//                                block below the Integrations grid.
//
// The pairing code only ever comes from POST /api/phone/{enable,pairing,reset}
// (loopback + X-Pulse); it is never in /api/summary. It rides in the URL
// FRAGMENT (#pair=…), which a browser never sends to a server; the phone's
// pairing page trades it for a cookie and removes it from the address bar.
import { useId, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Btn } from './ui.jsx';
import { BRAND } from './lib.js';

export function QrCode({ text, size = 184, label }) {
  const qr = useMemo(() => {
    const q = qrcode(0, 'M'); // 0 = smallest version that fits
    q.addData(text);
    q.make();
    return q;
  }, [text]);
  const n = qr.getModuleCount();
  const quiet = 4; // the standard 4-module quiet zone
  const dim = n + quiet * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  }
  return (
    <svg className="qr" viewBox={`0 0 ${dim} ${dim}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={dim} height={dim} fill="var(--qr-bg)" />
      <path d={d} fill="var(--qr-fg)" />
    </svg>
  );
}

export function PhonePairing({ data, phone: phoneIn, pairing, busy, onNewCode, onHide }) {
  // `phone` = System's reply-aware block (fresher than data.phone right after
  // enable / reset). The QR is built from ITS addresses + the code in state,
  // not from the reply's frozen pairing.urls: the PC's address (a DHCP renew,
  // another Wi-Fi) or the phone port (a restart) can change while this stays
  // open, and the codeId check doesn't notice that — the code is the same.
  const phone = phoneIn || (data && data.phone) || {};
  const live = pairing && pairing.code && Array.isArray(phone.addresses)
    ? phone.addresses.filter((a) => a && a.address && a.url).map((a) => ({ address: a.address,
      url: pairing.edit && pairing.edit.secret ? a.url + 'pair#pair=' + pairing.code + '&edit=' + pairing.edit.secret : a.url + '#pair=' + pairing.code }))
    : null;
  const urls = live || ((pairing && Array.isArray(pairing.urls)) ? pairing.urls : []);
  // The pick is the ADDRESS, not an index: a new code's reply may list the
  // addresses in another order, and the chosen network must not silently swap.
  const [pickAddr, setPickAddr] = useState(null);
  const [copied, setCopied] = useState(false);
  const selId = useId();
  if (!urls.length) {
    return (
      <span className="hint">
        No home-network address found on this PC. Connect it to your Wi-Fi or Ethernet, then reopen this.
      </span>
    );
  }
  const cur = urls.find((u) => u.address === pickAddr) || urls[0];
  const plain = cur.url.replace(/#.*$/, '').replace(/pair$/, '');
  const edit = pairing && pairing.edit;
  const ifaceOf = (addr) => ((phone.addresses || []).find((a) => a.address === addr) || {}).iface;
  const labelOf = (u) => u.address + (ifaceOf(u.address) ? ' · ' + ifaceOf(u.address) : '');
  // The firewall prompt + "Private network" advice is Windows wording; the
  // server says it is on Windows by offering the tray / run-at-startup.
  const onWindows = !!((data && data.tray && data.tray.supported) || (data && data.startup && data.startup.supported));

  async function copy() {
    try {
      await navigator.clipboard.writeText(cur.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (_) { /* clipboard blocked: the QR still works */ }
  }

  return (
    <div className="phone-pair">
      <QrCode text={cur.url} label={`QR code that pairs a phone with ${BRAND} at ${plain}`} />
      <div className="phone-pair-t">
        {edit ? (
          <p className="hint">
            <b>This code lets ONE phone change settings</b> — budgets, plan costs, Claude accounts, the display currency —
            and install updates. It works once, until {new Date(edit.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            A phone already paired view only can scan it too. Never Stop, keys or integrations.
          </p>
        ) : null}
        <p className="hint">
          <b>Scan this with your phone’s camera</b> while it’s on the same Wi-Fi. It opens {BRAND} and remembers this
          phone, so next time just open <span className="mono nowrap">{plain}</span>.
        </p>
        {/* A native select, not a Seg: adapter names ("vEthernet (WSL (Hyper-V
            firewall))") are long, and segmented buttons overlapped with two of
            them. The closed select clips; its option list shows the full text. */}
        {urls.length > 1 ? (
          <div className="setting cur-set phone-addr">
            <label className="setting-l" htmlFor={selId}>Network address</label>
            <select
              id={selId}
              className="input cur-sel"
              value={cur.address}
              title={labelOf(cur)}
              onChange={(e) => setPickAddr(e.target.value)}
            >
              {urls.map((u) => <option key={u.address} value={u.address}>{labelOf(u)}</option>)}
            </select>
          </div>
        ) : null}
        <div className="phone-pair-acts">
          <Btn size="sm" icon="copy" onClick={copy}>{copied ? 'Copied' : 'Copy pairing link'}</Btn>
          <Btn size="sm" variant="ghost" icon="refresh" disabled={busy} onClick={onNewCode}
            title="Makes a new code. Every phone paired so far has to scan again.">
            {busy ? 'Making a new code…' : 'New code'}
          </Btn>
          {onHide ? <Btn size="sm" variant="ghost" onClick={onHide}>Hide code</Btn> : null}
        </div>
        <p className="hint">
          Only this code gets in: other devices on the Wi-Fi see a “not paired” page. <b>New code</b> unpairs every phone,
          and turning Phone access off does too.{' '}
          {onWindows ? (
            <>
              If the phone can’t connect, allow {BRAND} on <b>Private</b> networks when Windows Firewall asks, and check
              that this PC’s Wi-Fi is set to Private.
            </>
          ) : (
            <>If the phone can’t connect, check that this computer’s firewall lets devices on your home network reach {BRAND}.</>
          )}
        </p>
      </div>
    </div>
  );
}
