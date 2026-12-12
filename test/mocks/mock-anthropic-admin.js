// Mock Anthropic Admin API for test/anthropic-api.test.sh.
//
// Serves the three endpoints the Anthropic API usage source reads:
//   GET /v1/organizations/analytics/usage   (beta; hourly rows by product × model × api_key_id)
//   GET /v1/organizations/analytics/cost    (beta; + cost_type; amounts in CENTS as strings)
//   GET /v1/organizations/usage_report/messages (legacy hourly token report, buckets incl. empty ones)
// Fixture rows sit at fixed hours relative to the mock's start (A = 30 h ago,
// C = 10 h ago, B = 3 h ago — far from any hour edge a test run could cross).
//
// Observable for the suite (/__stats): call counts per endpoint, keyInUrl (the
// key or any "sk-ant" in a URL), badAuth, missing beta / version headers, the
// User-Agent seen, paging violations (a page request whose other params
// changed), group_by sets seen, and every requested range.
// Control: /__reset, /__mode?set=ok|401|429|500|report403|nocursor|a400|endless|endlessRecent[&delay=ms],
// /__refreshed?hoursAgo=N|null (data_refreshed_at; null = no export yet: empty
// data), /__pid. Never prints the key.
//   report403      only the legacy hourly report answers 403
//   nocursor       analytics pages say has_more without a next_page
//   a400           analytics answers 400 (e.g. HIPAA readiness)
//   endless        analytics usage pages never end (fresh cursor each time)
//   endlessRecent  the same, only for ranges starting within the last 40 days
const http = require('http');
const url = require('url');

const PORT = parseInt(process.argv[2], 10) || 5161;
const KEY = process.env.AAPI_KEY || 'sk-ant-admin01-fake-DO-NOT-LOG-0123';
const H = 3600 * 1000;
const T0 = Math.floor(Date.now() / H) * H;
const A = T0 - 30 * H, C = T0 - 10 * H, B = T0 - 3 * H;
let refreshedHoursAgo = 20; // data_refreshed_at = T0 - this (null: no export yet)
let mode = 'ok';
let delayMs = 0;
const zero = () => ({ total: 0, usage: 0, cost: 0, report: 0, other: 0, keyInUrl: 0, badAuth: 0, missingBeta: 0,
  missingVersion: 0, pageViolations: 0, ua: '', groups: {}, ranges: [] });
let stats = zero();

const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const G = (o) => Object.assign({ product: null, model: null, context_window: null, inference_geo: null, speed: null,
  workspace_id: null, service_tier: null, actor: null, actor_type: null, api_key_id: null, organization_id: null, tags: null }, o);
const U = (o) => ({ uncached_input_tokens: o.i || 0, cache_creation: { ephemeral_1h_input_tokens: o.w1 || 0, ephemeral_5m_input_tokens: o.w5 || 0 },
  cache_read_input_tokens: o.cr || 0, output_tokens: o.o || 0, total_tokens: (o.i || 0) + (o.o || 0) + (o.cr || 0) + (o.w5 || 0) + (o.w1 || 0),
  server_tool_use: { web_search_requests: o.ws || 0 }, requests: o.rq == null ? null : o.rq });

// ---- billed fixture (analytics) ----
function usageRows() {
  return [
    { h: A, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_app' }, u: { i: 1000, o: 500, cr: 200, w5: 100, ws: 2, rq: 10 } },
    { h: A, g: { product: 'claude_code', model: 'claude-opus-5-5', api_key_id: 'apikey_cc' }, u: { i: 5000, o: 5000, rq: 7 } },
    { h: A, g: { product: null, model: null, api_key_id: null }, u: { rq: 3 } }, // code execution: no product, no model
    { h: A, g: { product: null, model: 'claude-haiku-5-5', api_key_id: null }, u: { i: 400, o: 100, rq: 2 } }, // unattributed
    { h: A - 2 * H, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_mixed' }, u: { i: 10, o: 10, rq: 5 } },
    { h: A - 2 * H, g: { product: 'claude_code', model: 'claude-opus-5-5', api_key_id: 'apikey_mixed' }, u: { i: 10, o: 10, rq: 1 } },
    { h: C, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_app' }, u: { o: 1000000, rq: 4 } },
  ];
}
function costRows() {
  return [
    { h: A, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_app', cost_type: 'tokens', token_type: null }, a: '1234.500000' },
    { h: A, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_app', cost_type: 'web_search', token_type: null }, a: '2.000000' },
    { h: A, g: { product: 'claude_code', model: 'claude-opus-5-5', api_key_id: 'apikey_cc', cost_type: 'tokens', token_type: null }, a: '5000.000000' },
    { h: A, g: { product: null, model: null, api_key_id: null, cost_type: 'code_execution', token_type: null }, a: '50.000000' },
    { h: A, g: { product: null, model: 'claude-haiku-5-5', api_key_id: null, cost_type: 'tokens', token_type: null }, a: '100.000000' },
    { h: A - 2 * H, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_mixed', cost_type: 'tokens', token_type: null }, a: '300.000000' },
    { h: A - 2 * H, g: { product: 'claude_code', model: 'claude-opus-5-5', api_key_id: 'apikey_mixed', cost_type: 'tokens', token_type: null }, a: '400.000000' },
    { h: C, g: { product: 'messages_api', model: 'claude-sonnet-5-5', api_key_id: 'apikey_app', cost_type: 'tokens', token_type: null }, a: '777.000000' },
  ];
}
// ---- estimate fixture (legacy hourly report) ----
function reportResults(h) {
  const R = (o) => Object.assign({ uncached_input_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    cache_read_input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 0 }, account_id: null, api_key_id: null,
    service_account_id: null, workspace_id: null, model: null, service_tier: 'standard', context_window: '0-200k',
    inference_geo: 'not_available', speed: 'standard' }, o);
  if (h === C) return [R({ model: 'claude-sonnet-5-5', api_key_id: 'apikey_app', output_tokens: 1000000 })];
  if (h === B) return [
    R({ model: 'claude-sonnet-5-5', api_key_id: 'apikey_app', uncached_input_tokens: 1000000, output_tokens: 1000000 }), // $12
    R({ model: 'claude-haiku-5-5', api_key_id: 'apikey_app', uncached_input_tokens: 1000000, context_window: '200k-1M' }), // > 100K tier: $0.50
    R({ model: 'claude-sonnet-5-5', api_key_id: 'apikey_app', output_tokens: 1000000, service_tier: 'batch' }), // half of $10
    R({ model: 'claude-sonnet-5-5', api_key_id: 'apikey_cc', output_tokens: 1000000 }), // Claude Code key: withheld
    R({ model: 'claude-sonnet-5-5', api_key_id: 'apikey_mixed', output_tokens: 1000000 }), // key also used by Claude Code: withheld
    R({ model: 'claude-sonnet-5-5', api_key_id: null, output_tokens: 1000000 }), // no key: withheld
    R({ model: 'claude-sonnet-5-5', api_key_id: 'apikey_new', output_tokens: 1000000 }), // never billed yet: withheld
  ];
  return [];
}

const json = (s, code, obj, hdr) => { s.writeHead(code, Object.assign({ 'Content-Type': 'application/json', 'request-id': 'req_mock' }, hdr || {})); s.end(JSON.stringify(obj)); };
const err = (s, code, type, msg, hdr) => json(s, code, { type: 'error', error: { type, message: msg }, request_id: 'req_mock' }, hdr);
const cursors = new Map(); // cursor → the query signature it was issued for
function sigOf(q) { return Object.keys(q).filter((k) => k !== 'page').sort().map((k) => k + '=' + [].concat(q[k]).join(',')).join('&'); }

http.createServer((q, s) => {
  const u = url.parse(q.url, true);
  const p = String(u.pathname || '');
  if (p === '/__stats') return json(s, 200, Object.assign({ mode, pid: process.pid, T0, A, B, C, refreshedHoursAgo }, stats));
  if (p === '/__reset') { stats = zero(); return json(s, 200, { ok: true }); }
  if (p === '/__mode') { mode = String(u.query.set || 'ok'); delayMs = Number(u.query.delay) || 0; return json(s, 200, { ok: true, mode }); }
  if (p === '/__refreshed') { refreshedHoursAgo = u.query.hoursAgo === 'null' ? null : Number(u.query.hoursAgo); return json(s, 200, { ok: true, refreshedHoursAgo }); }
  stats.total++;
  if (/sk-ant/i.test(q.url) || q.url.includes(KEY)) stats.keyInUrl++;
  stats.ua = String(q.headers['user-agent'] || '');
  if (q.headers['x-api-key'] !== KEY) { stats.badAuth++; return err(s, 401, 'authentication_error', 'invalid x-api-key'); }
  if (q.headers['anthropic-version'] !== '2026-10-21') stats.missingVersion++;
  const analytics = p === '/v1/organizations/analytics/usage' || p === '/v1/organizations/analytics/cost';
  if (analytics && q.headers['anthropic-beta'] !== 'analytics-usage-cost-2026-08-24') {
    stats.missingBeta++;
    return err(s, 400, 'invalid_request_error', 'This endpoint is in beta: requests must send analytics-usage-cost-2026-08-24');
  }
  if (p === '/v1/organizations/analytics/usage') stats.usage++;
  else if (p === '/v1/organizations/analytics/cost') stats.cost++;
  else if (p === '/v1/organizations/usage_report/messages') stats.report++;
  else { stats.other++; return err(s, 404, 'not_found_error', 'no such route'); }
  if (mode === '401') return err(s, 401, 'authentication_error', 'revoked');
  if (mode === '429') return err(s, 429, 'rate_limit_error', 'slow down', { 'retry-after': '120' });
  if (mode === '500') return err(s, 500, 'api_error', 'boom');
  if (mode === 'report403' && p.endsWith('/messages')) return err(s, 403, 'permission_error', 'not allowed for this key');
  if (mode === 'a400' && analytics) return err(s, 400, 'invalid_request_error', 'not available for this organization');

  const qq = u.query;
  const start = Date.parse(qq.starting_at), end = qq.ending_at ? Date.parse(qq.ending_at) : start + 31 * 24 * H;
  if (!isFinite(start) || !isFinite(end)) return err(s, 400, 'invalid_request_error', 'bad range');
  stats.ranges.push(p.split('/').pop() + ':' + iso(start) + '..' + iso(end));
  const gb = [].concat(qq['group_by[]'] || []).sort().join(',');
  stats.groups[p.split('/').pop()] = gb;
  // Paging: the cursor must come back with every other parameter unchanged.
  let offset = 0;
  if (qq.page) {
    const c = cursors.get(qq.page);
    if (!c) return err(s, 410, 'invalid_request_error', 'cursor expired');
    if (c.sig !== sigOf(qq)) { stats.pageViolations++; return err(s, 400, 'invalid_request_error', 'parameters changed'); }
    offset = c.offset;
  }
  const page = (all, size, extra) => {
    const data = all.slice(offset, offset + size);
    const more = offset + size < all.length;
    let next = null;
    if (more) { next = 'cur_' + Math.random().toString(36).slice(2); cursors.set(next, { sig: sigOf(qq), offset: offset + size }); }
    json(s, 200, Object.assign({ data, has_more: more, next_page: next }, extra || {}));
  };
  const refreshedIso = refreshedHoursAgo == null ? null : iso(T0 - refreshedHoursAgo * H);
  if (analytics && (mode === 'endless' || (mode === 'endlessRecent' && start >= T0 - 40 * 24 * H)) && p.endsWith('/usage')) {
    const next = 'cur_' + Math.random().toString(36).slice(2);
    cursors.set(next, { sig: sigOf(qq), offset: 0 });
    return setTimeout(() => json(s, 200, { data: [], has_more: true, next_page: next, data_refreshed_at: refreshedIso }), delayMs);
  }
  if (analytics && refreshedHoursAgo == null) return json(s, 200, { data: [], has_more: false, next_page: null, data_refreshed_at: null });
  if (analytics) {
    const isCost = p.endsWith('/cost');
    const rows = (isCost ? costRows() : usageRows()).filter((r) => r.h >= start && r.h < end).sort((a, b) => a.h - b.h)
      .map((r) => {
        const row = { starting_at: iso(r.h), ending_at: iso(r.h + H), group: G(r.g) };
        if (isCost) { row.group.cost_type = r.g.cost_type; row.group.token_type = r.g.token_type; row.cost = { amount: r.a, list_amount: r.a, currency: 'USD', requests: null }; }
        else row.usage = U(r.u);
        return row;
      });
    if (mode === 'nocursor') return json(s, 200, { data: rows.slice(0, 2), has_more: true, next_page: null, data_refreshed_at: refreshedIso });
    // Page size 2 regardless of `limit`, so every refresh pages.
    return page(rows, 2, { data_refreshed_at: refreshedIso });
  }
  // legacy: one bucket per hour, empty ones included, oldest first; 5 per page
  const buckets = [];
  for (let h = Math.floor(start / H) * H; h < end; h += H) buckets.push({ starting_at: iso(h), ending_at: iso(h + H), results: reportResults(h) });
  page(buckets, 5);
}).listen(PORT, '127.0.0.1', () => console.log('mock-anthropic-admin listening on ' + PORT));
