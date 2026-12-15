#!/bin/bash
# v2.5.0 Codex log + limits refresh.
#   Part 1 (unit, require(server.js)):
#     re-emitted token_count (only the rate limits moved) never counts twice;
#     incomplete / resampled responses count their real delta; a
#     fill_to_context_window reset adds nothing; forks count only their own
#     turns (owned thread_settings_applied boundary; pre-0.152 forks fail
#     open); paginated item_completed UserMessage titles (never a subagent's);
#     guardian raw_response_completed + token_usage_record (cxr keys, tier
#     standard on Codex >= 0.151); selected vs effective service tier
#     (codexSpeedFor, the gpt-unknown backfill); .jsonl.zst rollouts (zlib
#     zstd, SKIP without it); limit_id families, per-window merge, retained
#     windows dropped once rolled, quota extras; wham/usage + profiles/me
#     normalisation; request_user_input = waiting (namespace + _async rules);
#     web_search_call fees; window-by-length labels; local models at $0.
#   Part 2 (e2e, real servers): archived_sessions + .zst + guardian global
#     dedup, local models never logged as unknown, a waiting Codex session,
#     an archived rollout that ended mid-tool is not "working", the weekly
#     window in the PRIMARY slot reaches /api/statusline and --summary, and
#     the opt-in wham/usage call (account reading wins when fresher, null /
#     429 / 401 keep the rollout, legacy consent and a redirected profiles
#     endpoint make NO call, the token and account ids never leak).
# Owns ports 5131 (mock chatgpt.com) + 5132-5139 (servers); fails fast if busy.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
MOCKP=5131
SRV=""; MOCK=""
cleanup() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; [ -n "$MOCK" ] && kill "$MOCK" 2>/dev/null; wait 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT
for p in 5131 5132 5133 5134 5135 5136 5137 5138 5139; do
  # A refused loopback connect can take ~2 s on Windows: rc 7 = refused (free),
  # anything that ANSWERS (rc 0 / 52 / 22) is busy; rc 28 (timeout) is not.
  curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$p/"; rc=$?
  if [ $rc -ne 7 ] && [ $rc -ne 28 ]; then echo "FAIL  port $p is busy (curl rc $rc)"; exit 1; fi
done

# ---- containment: every path the server or a parser could touch is in $WORK --
IS_WIN=0; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
for v in $(compgen -e); do case $v in BURNGLASS_*|NIGHTGLASS_*) unset "$v" ;; esac; done
unset PULSE_HISTORY_DIR PULSE_MODES_FILE CODEX_HOME CLAUDE_CONFIG_DIR GEMINI_CLI_HOME CONTINUE_GLOBAL_DIR 2>/dev/null
FAKEHOME=$WORK/userhome
mkdir -p "$FAKEHOME/AppData/Roaming" "$FAKEHOME/AppData/Local" "$FAKEHOME/tmp"
export HOME=$FAKEHOME
if [ "$IS_WIN" = 1 ]; then
  export USERPROFILE="$(cygpath -w "$FAKEHOME")"
  export APPDATA="$(cygpath -w "$FAKEHOME/AppData/Roaming")"
  export LOCALAPPDATA="$(cygpath -w "$FAKEHOME/AppData/Local")"
  export TEMP="$(cygpath -w "$FAKEHOME/tmp")" TMP="$(cygpath -w "$FAKEHOME/tmp")"
fi
if ! node -e 'const p=require("path");process.exit(p.resolve(require("os").homedir()).toLowerCase()===p.resolve(process.argv[1]).toLowerCase()?0:1)' "$FAKEHOME"; then
  echo "FAIL  os.homedir() is not the fake home — refusing to run"; exit 1
fi
export PULSE_NO_TRAY_SPAWN=1 PULSE_NO_STRIP_SPAWN=1 PULSE_SUMMARY_MEMO_MS=0 PULSE_LIVE_STATE_MEMO_MS=0
export GEMINI_DIR=$WORK/none/gemini CONTINUE_DIR=$WORK/none/continue CLINE_DIR=$WORK/none/cline ROO_DIR=$WORK/none/roo ANTIGRAVITY_DIR=$WORK/none/ag
export CLAUDE_DIR=$WORK/claude CODEX_DIR=$WORK/none/codex PULSE_HOME=$WORK/unit-home
mkdir -p "$CLAUDE_DIR/projects" "$PULSE_HOME"
HAS_ZSTD=0; node -e 'process.exit(typeof require("zlib").zstdCompressSync==="function"?0:1)' && HAS_ZSTD=1

FAIL=0

# =============================================================================
# Part 1 — unit checks against the real parser functions
# =============================================================================
cat > "$WORK/unit.js" <<'EOF'
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const [SERVER, DIR] = process.argv.slice(2);
const warns = [];
const origWarn = console.warn;
console.warn = (...a) => { warns.push(a.join(' ')); };
console.log = () => {}; // the parsers narrate; this script prints via out()
const S = require(SERVER);
const out = (s) => process.stdout.write(s + '\n');
let fail = 0;
const ok = (c, m) => { out((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fail = 1; };
const near = (a, b, eps = 1e-9) => typeof a === 'number' && Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
const iso = (ms) => new Date(ms).toISOString();
const ep = (ms) => Math.round(ms / 1000);
const now = Date.now();
let n = 0;
const file = (lines, name) => {
  const f = path.join(DIR, name || ('rollout-' + (++n) + '.jsonl'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return f;
};
const U = (i, c, o, r, t) => ({ input_tokens: i, cached_input_tokens: c, output_tokens: o, reasoning_output_tokens: r || 0, total_tokens: t });
const meta = (t, p) => ({ timestamp: iso(t), type: 'session_meta', payload: Object.assign({ cwd: '/p', model_provider: 'openai' }, p) });
const ctx = (t, model) => ({ timestamp: iso(t), type: 'turn_context', payload: { model } });
const tsa = (t, set, threadId) => ({ timestamp: iso(t), type: 'event_msg', payload: Object.assign(threadId ? { thread_id: threadId } : {},
  { type: 'thread_settings_applied', thread_settings: Object.assign({ model: 'x', model_provider_id: 'openai' }, set) }) });
const tc = (t, last, total, rl) => ({ timestamp: iso(t), type: 'event_msg', payload: { type: 'token_count',
  info: last || total ? Object.assign({}, last ? { last_token_usage: last } : {}, total ? { total_token_usage: total } : {}) : null, rate_limits: rl || null } });
const ev = (t, p) => ({ timestamp: iso(t), type: 'event_msg', payload: p });
const ri = (t, p) => ({ timestamp: iso(t), type: 'response_item', payload: p });
const parse = (lines, name) => S.parseCodexFile(file(lines, name));
const sumCost = (r) => r.entries.reduce((a, e) => a + e.cost, 0);
const toks = (e) => e.inputTokens + e.cacheRead + e.cacheWrite5m + e.outputTokens;
const meters = (...snaps) => S.codexMetersFromSnapshot(snaps.reduce((acc, s) => S.mergeCodexRate(acc, s), null));
const B = (m, k) => m && m.buckets.find((b) => b.key === k);
const W = (pct, mins, resetMs) => ({ used_percent: pct, window_minutes: mins, resets_at: ep(resetMs) });

// ---- F1: re-emitted token_count -------------------------------------------
{
  const A = U(1000, 800, 100, 50, 1100), At = U(1000, 800, 100, 50, 1100);
  const Bl = U(2000, 0, 200, 0, 2200), Bt = U(3000, 800, 300, 50, 3300);
  const head = [meta(now - 9e5, { session_id: 'dup', id: 'dup' }), ctx(now - 8e5, 'gpt-5.2')];
  const re = parse([...head, tc(now - 7e5, A, At),
    tc(now - 6.995e5, A, At, { primary: W(40, 300, now + 3600e3) }),
    tc(now - 6.99e5, A, At, { primary: W(45, 300, now + 3600e3) }),
    tc(now - 6e5, Bl, Bt)]);
  const ctl = parse([...head, tc(now - 7e5, A, At), tc(now - 6e5, Bl, Bt)]);
  ok(re.entries.length === 2, 'F1: two responses + two re-emits -> 2 entries (got ' + re.entries.length + ')');
  ok(re.entries.reduce((a, e) => a + toks(e), 0) === 3300, 'F1: tokens = 3300 (A 1100 + B 2200)');
  ok(near(sumCost(re), sumCost(ctl)), 'F1: cost = cost(A) + cost(B), same as without the re-emits');
  const m = meters(re.codexRateSnapshot);
  ok(B(m, 'codex_primary') && B(m, 'codex_primary').pct === 45, 'F1: the re-emits\' rate limits are still read (primary 45%)');
  // Lines with ONLY last_token_usage (old / fixture rollouts) keep counting.
  const lo = parse([...head, tc(now - 7e5, A, null), tc(now - 6e5, A, null)]);
  ok(lo.entries.length === 2, 'F1: two identical last-only lines still give 2 entries');
  // fill_to_context_window: total -> {total_tokens: cw}, last -> {total_tokens: delta}
  const fill = parse([...head, tc(now - 7e5, A, At),
    tc(now - 6.9e5, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 198900 },
      { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 200000 }),
    tc(now - 6e5, U(500, 0, 50, 0, 550), U(500, 0, 50, 0, 200550))]);
  ok(fill.entries.length === 2 && fill.entries[1].inputTokens === 500 && fill.entries[1].outputTokens === 50,
    'F1: a fill_to_context_window reset adds nothing, the next response counts its own 500/50');
  // SpendingOnly (incomplete / resampled): total advances, last is still A's.
  const sp = parse([...head, tc(now - 7e5, A, At), tc(now - 6e5, A, U(1300, 800, 130, 50, 1430))]);
  ok(sp.entries.length === 2 && sp.entries[1].inputTokens === 300 && sp.entries[1].outputTokens === 30,
    'F1: an incomplete response counts the total\'s delta (300/30), not the stale last usage');
}

// ---- F2: forks --------------------------------------------------------------
{
  const T1 = U(1000, 0, 100, 0, 1100), T2 = U(2000, 0, 200, 0, 2200), T3 = U(2600, 0, 260, 0, 2860);
  const ft = now - 3e5; // fork time: the copied lines are re-stamped with it
  const child = (own, ownedTsa) => [
    meta(ft, Object.assign({ session_id: 'C', id: 'C', forked_from_id: 'P', cwd: '/child', cli_version: '0.160.0' }, own)),
    meta(ft + 1, { session_id: 'P', id: 'P', cwd: '/parent' }),
    tsa(ft + 2, { service_tier: null }, 'P'),
    ctx(ft + 3, 'gpt-5.2'),
    tc(ft + 4, T1, T1, { primary: W(10, 300, now + 3600e3) }),
    ri(ft + 5, { type: 'function_call', name: 'shell', call_id: 'pc1', arguments: '{}' }),
    tc(ft + 6, U(1000, 0, 100, 0, 1100), T2, { primary: W(10, 300, now + 3600e3) }),
    ev(ft + 7, { type: 'user_message', message: 'parent prompt' }),
    ownedTsa,
    ctx(ft + 9, 'gpt-5.2'),
    tc(ft + 10, U(600, 0, 60, 0, 660), T3),
  ];
  const c = parse(child({}, tsa(ft + 8, { service_tier: null }, 'C')));
  ok(c.entries.length === 1, 'F2: a fork counts only its own turn (got ' + c.entries.length + ')');
  const e = c.entries[0] || {};
  ok(e.sessionId === 'C' && e.project === '/child', 'F2: the FIRST session_meta identifies the file (session C, cwd /child; got ' + e.sessionId + ' ' + e.project + ')');
  ok(e.inputTokens === 600 && e.outputTokens === 60, 'F2: the own turn counts its delta over the copied total (600/60)');
  ok(c.codexRateSnapshot === null, 'F2: the copied rate readings (the parent\'s, re-stamped) are dropped');
  ok(c.conv === null, 'F2: the copied open tool call is not this thread\'s live state');
  const old = parse(child({ cli_version: '0.150.0' }, tsa(ft + 8, { service_tier: null })));
  ok(old.entries.length === 3, 'F2: a pre-0.152 fork (no thread_id on the snapshot) fails open (3 entries)');
  // A pre-0.152 fork resumed later by a newer Codex: the resume persists an
  // OWNED snapshot at the resume point, which is not the fork boundary.
  const res = parse([...child({ cli_version: '0.150.0' }, tsa(ft + 8, { service_tier: null })),
    tsa(ft + 20, { service_tier: null }, 'C'), ctx(ft + 21, 'gpt-5.2'), tc(ft + 22, U(700, 0, 70, 0, 770), U(3300, 0, 330, 0, 3630))]);
  ok(res.entries.length === 4 && res.entries[2].inputTokens === 600 && res.entries[3].inputTokens === 700,
    'F2: a pre-0.152 fork resumed by a newer Codex keeps its own pre-resume turns (fails open, 4 entries; got ' + res.entries.length + ')');
  const unk = parse(child({ cli_version: undefined }, tsa(ft + 8, { service_tier: null }, 'C')));
  ok(unk.entries.length === 3, 'F2: a fork without cli_version fails open (3 entries; got ' + unk.entries.length + ')');
  const ag = parse([
    meta(ft, { session_id: 'R', id: 'C2', forked_from_id: 'R', cli_version: '0.160.0', source: { subagent: { thread_spawn: { parent_thread_id: 'R', depth: 1 } } } }),
    meta(ft + 1, { session_id: 'R', id: 'R' }),
    ctx(ft + 2, 'gpt-5.2'), tc(ft + 3, T1, T1),
    tsa(ft + 4, {}, 'C2'), ctx(ft + 5, 'gpt-5.2'), tc(ft + 6, U(1000, 0, 100, 0, 1100), T2),
  ]);
  ok(ag.entries.length === 1 && ag.entries[0].sessionId === 'R' && ag.entries[0].sidechain === true,
    'F2: an agent fork stays a sidechain grouped under the root R');
}

// ---- F3: paginated titles ----------------------------------------------------
{
  const pg = parse([meta(now - 9e5, { session_id: 'pg1', id: 'pg1' }),
    ev(now - 8e5, { type: 'task_started' }),
    ri(now - 7.9e5, { type: 'function_call', name: 'shell', call_id: 'c1', arguments: '{}' }),
    ri(now - 7.8e5, { type: 'function_call_output', call_id: 'c1', output: 'ok' }),
    ev(now - 7.7e5, { type: 'item_completed', thread_id: 'pg1', turn_id: 't0', item: { type: 'UserMessage', id: 'u1',
      content: [{ type: 'text', text: 'Refactor  the', text_elements: [] }, { type: 'local_image', path: '/x.png' }, { type: 'text', text: ' parser' }] } })]);
  ok(pg.sessionMeta.pg1 && pg.sessionMeta.pg1.firstUserText === 'Refactor the parser', 'F3: item_completed UserMessage is the title, text parts joined (got "' + (pg.sessionMeta.pg1 || {}).firstUserText + '")');
  ok(pg.conv && pg.conv.kind === 'prompt', 'F3: a paginated user message is a "prompt" step (mid-turn steering)');
  const gd = parse([meta(now - 9e5, { session_id: 'pg1', id: 'g9', source: { subagent: { other: 'guardian' } } }),
    ev(now - 8e5, { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'GUARDIAN PROMPT' }] } }),
    ev(now - 7e5, { type: 'user_message', message: 'GUARDIAN PROMPT 2' })]);
  ok(gd.sessionMeta.pg1 && gd.sessionMeta.pg1.firstUserText === '', 'F3: a subagent (guardian) rollout never sets the root\'s title');
}

// ---- F4: guardian usage ---------------------------------------------------------
{
  const u = U(10000, 0, 1000, 0, 11000);
  const par = parse([meta(now - 9e5, { session_id: 'p1', id: 'p1', cli_version: '0.176.0' }),
    ctx(now - 8e5, 'gpt-5.5'), tc(now - 7e5, u, u),
    { timestamp: iso(now - 6.9e5), type: 'token_usage_record', payload: { thread_id: 'p1', turn_id: 't', session_id: 'p1', root_turn_id: 't', response_id: 'RP', model: 'gpt-5.5', usage: u, turn_token_usage: u, thread_token_usage: u } },
    ev(now - 6.8e5, { type: 'raw_response_completed', response_id: 'R1', guardian: { parent_turn_id: 't', model: 'codex-auto-review', incomplete_error: false }, token_usage: u }),
    ev(now - 6.7e5, { type: 'raw_response_completed', response_id: 'R2', guardian: { parent_turn_id: 't', model: 'gpt-5.6-luna' }, token_usage: u }),
    ev(now - 6.6e5, { type: 'raw_response_completed', response_id: 'R3', guardian: { parent_turn_id: 't', model: 'gpt-5.3-codex', incomplete_error: true }, token_usage: u }),
    ev(now - 6.5e5, { type: 'raw_response_completed', response_id: 'R4', token_usage: u })]);
  const keys = par.entries.map((e) => e.key);
  ok(par.entries.length === 4, 'F4: parent = its own token_count + 3 guardian responses (record + unattributed reply ignored; got ' + par.entries.length + ')');
  ok(['cxr:R1', 'cxr:R2', 'cxr:R3'].every((k) => keys.includes(k)) && !keys.includes('cxr:R4') && !keys.includes('cxr:RP'), 'F4: guardian entries keyed cxr:<response_id>');
  const r2 = par.entries.find((e) => e.key === 'cxr:R2') || {};
  ok(r2.model === 'gpt-5.6-luna' && r2.sidechain === true && r2.parseEffort === null && r2.serviceTier === 'standard',
    'F4: a guardian entry has its own model, sidechain, no borrowed effort, standard tier');
  const rev = (cli, extra) => parse([meta(now - 9e5, Object.assign({ session_id: 'p1', id: 'g1', parent_thread_id: 'p1', source: { internal: 'guardian' }, cli_version: cli }, extra)),
    tsa(now - 8.5e5, { service_tier: 'priority' }, 'g1'), ctx(now - 8e5, 'codex-auto-review'), tc(now - 6.85e5, u, u),
    { timestamp: iso(now - 6.8e5), type: 'token_usage_record', payload: { thread_id: 'g1', turn_id: 't', session_id: 'p1', root_turn_id: 't', response_id: 'R1', model: 'codex-auto-review', usage: u, turn_token_usage: u, thread_token_usage: u } },
    { timestamp: iso(now - 6.79e5), type: 'token_usage_record', payload: { thread_id: 'p1', turn_id: 't', session_id: 'p1', root_turn_id: 't', response_id: 'R9', usage: u, turn_token_usage: u, thread_token_usage: u } }]);
  const g = rev('0.176.0');
  ok(g.entries.length === 1 && g.entries[0].key === 'cxr:R1', 'F4: a reviewer rollout counts its token_usage_record (R1), not its token_count, and skips a copied parent record');
  ok(g.entries[0] && g.entries[0].serviceTier === 'standard' && g.entries[0].speed === 'standard', 'F4: Codex >= 0.151 sends no tier on reviewer requests -> standard');
  ok(g.entries[0] && g.entries[0].sessionId === 'p1' && g.entries[0].sidechain === true, 'F4: reviewer usage groups under the root session, sidechain');
  const gOld = rev('0.150.0');
  ok(gOld.entries[0] && gOld.entries[0].serviceTier === 'priority', 'F4: an older reviewer keeps its persisted tier');
  const leg = parse([meta(now - 9e5, { session_id: 'p1', id: 'g2', source: { subagent: { other: 'guardian' } } }), ctx(now - 8e5, 'gpt-5.4-mini'), tc(now - 7e5, u, u)]);
  ok(leg.entries.length === 1 && leg.entries[0].key.startsWith('cx:'), 'F4: a legacy guardian rollout without records keeps its token_count');
}

// ---- F5: selected vs effective tier ----------------------------------------------
{
  const u = U(100000, 0, 1000000, 0, 1100000);
  const one = (tier, model, early) => parse(early
    ? [meta(now - 9e5, { session_id: 'sp-' + (++n), id: 'x' + n }), tsa(now - 8.5e5, { service_tier: tier }), tc(now - 8e5, u, null), ctx(now - 7e5, model)]
    : [meta(now - 9e5, { session_id: 'sp-' + (++n), id: 'x' + n }), tsa(now - 8.5e5, { service_tier: tier }), ctx(now - 8e5, model), tc(now - 7e5, u, null)]).entries[0];
  const std = one(null, 'gpt-6-sol'), fast = one('priority', 'gpt-6-sol');
  ok(fast.speed === 'fast' && near(fast.cost, 2 * std.cost), 'F5: priority on a row with fastMult = fast, 2x');
  const uf = one('ultrafast', 'gpt-6-sol');
  ok(uf.speed === 'standard' && uf.serviceTier === 'ultrafast' && near(uf.cost, std.cost), 'F5: ultrafast on a row without ultrafastMult counts standard (tier still recorded)');
  const ds = one('priority', 'deepseek-flash');
  ok(ds.speed === 'standard', 'F5: priority on a row without a Fast price counts standard');
  const bf = one('priority', 'gpt-6-sol', true);
  ok(bf.model === 'gpt-6-sol' && bf.speed === 'fast' && near(bf.cost, fast.cost), 'F5: a token_count before the first turn_context is backfilled to fast 2x');
}

// ---- F6: compressed rollouts ------------------------------------------------------
if (typeof zlib.zstdCompressSync === 'function') {
  const lines = [ctx(now - 8e5, 'gpt-5.6-terra'), tc(now - 7e5, U(5000, 1000, 500, 0, 5500), U(5000, 1000, 500, 0, 5500))];
  const plainF = file(lines, 'zst/a/rollout-nm.jsonl');
  const zf = path.join(DIR, 'zst/b/rollout-nm.jsonl.zst');
  fs.mkdirSync(path.dirname(zf), { recursive: true });
  fs.writeFileSync(zf, zlib.zstdCompressSync(fs.readFileSync(plainF)));
  const a = S.parseCodexFile(plainF), b = S.parseCodexFile(zf);
  ok(b.entries.length === 1 && near(sumCost(a), sumCost(b)), 'F6: a .jsonl.zst rollout parses like its plain form');
  ok(a.entries[0].key === b.entries[0].key && a.entries[0].sessionId === b.entries[0].sessionId, 'F6: a meta-less rollout keeps the same key compressed (' + b.entries[0].key + ')');
  const bad = path.join(DIR, 'zst/rollout-bad.jsonl.zst');
  fs.writeFileSync(bad, Buffer.from('not zstd at all'));
  const w0 = warns.length;
  const r1 = S.parseCodexFile(bad), r2 = S.parseCodexFile(bad);
  ok(r1 && r1.entries.length === 0 && r2 && r2.entries.length === 0, 'F6: a corrupt .zst is an empty (cacheable) parse, never a throw');
  ok(warns.slice(w0).filter((x) => /could not decompress/.test(x)).length === 1, 'F6: ...with one warning');
} else out('SKIP  F6: this Node has no zlib zstd (needs >= 22.15 / 23.8)');

// ---- F0 / F8 / F9: rate limits ------------------------------------------------------
{
  const head = (sid, p) => meta(now - 40 * 60e3, Object.assign({ session_id: sid, id: sid }, p));
  const l1 = parse([head('lim-1'),
    tc(now - 20 * 60e3, null, null, { primary: W(100, 300, now + 90 * 60e3), secondary: W(87, 10080, now + 5 * 86400e3),
      plan_type: 'pro', credits: { has_credits: true, unlimited: false, balance: '1240' } }),
    tc(now - 10 * 60e3, null, null, { primary: { window_minutes: 300, resets_at: ep(now + 90 * 60e3) }, secondary: null,
      plan_type: 'pro', rate_limit_reached_type: 'workspace_owner_credits_depleted' }),
    tc(now - 3 * 60e3, null, null, { limit_id: 'codex_bengalfox', limit_name: 'gpt-5.2-codex-sonic', primary: W(3, 300, now + 3600e3), secondary: null, plan_type: 'promax' }),
    tc(now - 2.5 * 60e3, null, null, { limit_id: '__proto__', primary: W(9, 300, now + 3600e3) }),
    tc(now - 2.4 * 60e3, null, null, { limit_id: 7, primary: W(8, 300, now + 3600e3) })]);
  const m1 = meters(l1.codexRateSnapshot);
  ok(m1 && m1.buckets.length === 2 && B(m1, 'codex_primary').pct === 100 && B(m1, 'codex_secondary').pct === 87,
    'F0: another quota family / a junk limit_id never feeds the Codex meter (100 / 87)');
  ok(m1 && m1.planType === 'pro' && m1.credits && m1.credits.balance === '1240' && m1.credits.hasCredits === true, 'F9: plan + credits surfaced (codex family only: not "promax")');
  ok(m1 && m1.reachedType === 'workspace_owner_credits_depleted' && typeof m1.reachedAt === 'number', 'F9: the limit-reached reason comes from the newest snapshot, even one without used_percent');
  // No usable window anywhere: the plan, credits and blocked reason still come through.
  const l0 = parse([head('lim-0'), tc(now - 5 * 60e3, null, null, { primary: { window_minutes: 300 }, secondary: null,
    plan_type: 'business', credits: { has_credits: true, unlimited: false, balance: '0' }, rate_limit_reached_type: 'workspace_member_usage_limit_reached' })]);
  const m0 = meters(l0.codexRateSnapshot);
  ok(m0 && m0.buckets.length === 0 && m0.planType === 'business' && m0.credits && m0.reachedType === 'workspace_member_usage_limit_reached'
    && m0.asOf === now - 5 * 60e3 && m0.source === 'rollout',
    'F9: a reached-only snapshot (no usable window) still reports plan, credits + blocked reason, buckets [] (got ' + JSON.stringify(m0) + ')');
  const l2 = parse([head('lim-2'), tc(now - 2 * 60e3, null, null, { limit_id: 'codex', primary: W(50, 300, now + 90 * 60e3), secondary: null })]);
  const m2 = meters(l1.codexRateSnapshot, l2.codexRateSnapshot);
  ok(m2 && B(m2, 'codex_primary').pct === 50 && B(m2, 'codex_secondary') && B(m2, 'codex_secondary').pct === 87,
    'F8: a newer primary-only reading keeps the other window from an older file (50 / 87)');
  ok(m2 && B(m2, 'codex_secondary').asOf < B(m2, 'codex_primary').asOf && m2.asOf === B(m2, 'codex_primary').asOf, 'F8: each bucket carries its own asOf');
  ok(m2 && !m2.reachedType, 'F9: a later usable reading clears the limit-reached reason');
  const snap = (wins) => ({ ts: Math.max(...Object.values(wins).map((x) => x.ts)), windows: wins, latest: null, plan: null, credits: null });
  const m3 = S.codexMetersFromSnapshot(snap({ primary: { ts: now - 60e3, w: W(10, 300, now + 3600e3) }, secondary: { ts: now - 3 * 3600e3, w: W(50, 10080, now - 60e3) } }));
  ok(m3 && m3.buckets.length === 1 && B(m3, 'codex_primary'), 'F8: a carried-over window whose reset passed is dropped');
  const m4 = S.codexMetersFromSnapshot(snap({ primary: { ts: now - 60e3, w: W(10, 300, now - 1000) } }));
  ok(m4 && B(m4, 'codex_primary') && B(m4, 'codex_primary').stale === true, 'F8: the newest reading\'s rolled window stays, marked stale');
  const m5 = S.codexMetersFromSnapshot(snap({ primary: { ts: now - 10 * 60e3, w: { used_percent: 5, window_minutes: 300, resets_in_seconds: 3600 } } }));
  ok(m5 && B(m5, 'codex_primary').resetsAt === now - 10 * 60e3 + 3600e3, 'F8: resets_in_seconds is relative to the window\'s own reading');
  const m6 = S.codexMetersFromSnapshot(snap({ primary: { ts: now - 60e3, w: W(20, 10080, now + 86400e3) }, secondary: { ts: now - 3600e3, w: W(30, 10080, now + 86400e3) } }));
  ok(m6 && m6.buckets.length === 1 && B(m6, 'codex_primary'), 'F8: a newer reading with the same window length in the other slot replaces the old one');
  const m7 = S.codexMetersFromSnapshot(snap({ primary: { ts: now - 60e3, w: W(20, 10080, now + 86400e3) }, secondary: { ts: now - 6 * 3600e3, w: { used_percent: 40, window_minutes: 300 } } }));
  ok(m7 && m7.buckets.length === 1, 'F8: a carried-over window without a reset time is dropped once its length has passed');
  const np = parse([head('lim-3', { model_provider: 'my-proxy' }), tc(now - 60e3, null, null, { primary: W(70, 300, now + 3600e3) })]);
  ok(np.codexRateSnapshot === null, 'F0: a non-OpenAI provider\'s quota never feeds the ChatGPT Codex meter');
  const hostile = parse([head('lim-4'), tc(now - 60e3, null, null, { primary: W(10, 300, now + 3600e3), plan_type: 'Pro<b>', credits: { has_credits: true, unlimited: false, balance: '1e9' }, rate_limit_reached_type: 'bogus' })]);
  const mh = meters(hostile.codexRateSnapshot);
  ok(mh && !mh.planType && mh.credits && mh.credits.balance === null && !mh.reachedType, 'F9: hostile plan / balance / reached values are dropped');
  const pr = parse([head('lim-5'), tc(now - 60e3, null, null, { primary: W(10, 300, now + 3600e3), plan_type: '__proto__' })]);
  ok(!meters(pr.codexRateSnapshot).planType, 'F9: a reserved plan name is dropped');
  // G1: the weekly window in the PRIMARY slot
  const wk = parse([head('lim-6'), tc(now - 60e3, null, null, { primary: W(61, 10080, now + 86400e3), secondary: null })]);
  const mw = meters(wk.codexRateSnapshot);
  const bw = B(mw, 'codex_primary');
  ok(bw && bw.windowMinutes === 10080 && bw.label === 'Codex · weekly' && S.codexWindowIsWeekly(bw), 'G1: a weekly window in the primary slot is labelled + flagged weekly by its length');
  ok(S.codexWindowIsWeekly({ label: 'Codex · weekly' }) && !S.codexWindowIsWeekly({ label: 'Codex · session (5h)' }), 'G1: a pre-2.5 payload falls back on the label');
}
ok(S.codexLimitFamily(undefined) === 'codex' && S.codexLimitFamily('') === 'codex' && S.codexLimitFamily('Codex') === 'codex'
  && S.codexLimitFamily('codex-bengalfox') === 'codex_bengalfox' && S.codexLimitFamily('__proto__') === null && S.codexLimitFamily(7) === null,
  'F0: codexLimitFamily mirrors Codex (absent = codex, lowercase, - -> _, junk rejected)');

// ---- F10: wham/usage normalisation ----------------------------------------------------
{
  const r = S.normalizeCodexLimits({ plan_type: 'pro', account_id: 'acct-x', user_id: 'user-x',
    rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 63, limit_window_seconds: 18000, reset_after_seconds: 3600, reset_at: ep(now + 3600e3) },
      secondary_window: { used_percent: 20, limit_window_seconds: 604799, reset_after_seconds: 9, reset_at: ep(now + 86400e3) } },
    credits: { has_credits: true, unlimited: false, balance: '12.5', approx_local_messages: [1] },
    additional_rate_limits: [{ limit_name: 'GPT-5.2-Codex-Sonic', metered_feature: 'codex_bengalfox', rate_limit: { allowed: true, limit_reached: false, primary_window: { used_percent: 7, limit_window_seconds: 18000, reset_after_seconds: 1, reset_at: ep(now + 3600e3) } } },
      { limit_name: '__proto__', metered_feature: 'x' }],
    rate_limit_reached_type: { type: 'rate_limit_reached' }, rate_limit_upsell: { x: 1 }, rate_limit_reset_credits: { available_count: 2 } }, now);
  ok(r && r.windows.primary.w.window_minutes === 300 && r.windows.secondary.w.window_minutes === 10080 && r.windows.primary.src === 'account', 'F10: windows mapped (seconds -> minutes, rounded up)');
  ok(r && !JSON.stringify(r).includes('acct-x') && !JSON.stringify(r).includes('user-x') && !JSON.stringify(r).includes('available_count') && !JSON.stringify(r).includes('upsell'), 'F10: account_id / user_id / reset credits / upsell are never kept');
  ok(r && r.extra.length === 1 && r.extra[0].name === 'GPT-5.2-Codex-Sonic' && r.extra[0].primary.pct === 7, 'F10: other named limits kept apart in extra[] (reserved names dropped)');
  const m = S.codexMetersFromSnapshot(S.mergeCodexRate(null, r));
  ok(m && m.source === 'account' && B(m, 'codex_primary').pct === 63 && B(m, 'codex_primary').resetsAt === ep(now + 3600e3) * 1000 && m.credits.balance === '12.5', 'F10: an account reading becomes codexMeters (source account)');
  const nul = S.normalizeCodexLimits({ plan_type: 'plus', rate_limit: null }, now);
  ok(nul && Object.keys(nul.windows).length === 0, 'F10: a reply without windows (spend-controlled) keeps no windows');
  const sc = S.normalizeCodexLimits({ plan_type: 'business', rate_limit: null, credits: { has_credits: false, unlimited: false, balance: '0' },
    rate_limit_reached_type: { type: 'workspace_member_credits_depleted' } }, now);
  const msc = S.codexMetersFromSnapshot(S.mergeCodexRate(null, sc));
  ok(msc && msc.buckets.length === 0 && msc.source === 'account' && msc.planType === 'business' && msc.reachedType === 'workspace_member_credits_depleted',
    'F10: a spend-controlled reading (no windows) still reports plan + blocked reason, source account (got ' + JSON.stringify(msc) + ')');
  ok(S.codexMetersFromSnapshot(S.mergeCodexRate(null, S.normalizeCodexLimits({ plan_type: 'unknown', rate_limit: null }, now))) === null,
    'F10: a windowless reading with nothing to show stays null');
  ok(S.normalizeCodexLimits({ detail: 'nope' }) === null && S.normalizeCodexLimits([]) === null, 'F10: an unexpected shape is rejected');
}

// ---- F11: profiles/me metadata -------------------------------------------------------
{
  const day = new Date(now).toISOString().slice(0, 10);
  const r = S.normalizeCodexUsage({ stats: { lifetime_tokens: 5, daily_usage_buckets: [{ start_date: day, tokens: 9 }], longest_streak_days: 9, total_threads: 42, fast_mode_usage_percentage: 37.5, most_used_reasoning_effort: 'High', most_used_reasoning_effort_percentage: 140 },
    metadata: { stats_as_of: day, stats_error: 'sensitive upstream error' }, profile: { display_name: 'Test user', username: 'test.user' } });
  ok(r && r.partial === true && r.statsAsOf === day && r.todayTokens === 9, 'F11: stats_as_of -> statsAsOf, stats_error -> partial (windows still on the wall clock)');
  ok(r && !JSON.stringify(r).includes('sensitive') && !JSON.stringify(r).includes('Test user') && !JSON.stringify(r).includes('test.user'), 'F11: the error text and the profile never pass through');
  ok(r && r.longestStreakDays === 9 && r.totalThreads === 42 && r.fastModePct === 37.5 && r.mostUsedEffort === 'high' && r.mostUsedEffortPct === null, 'F11: additive stats (an out-of-range % dropped)');
  const bad = S.normalizeCodexUsage({ stats: { lifetime_tokens: 5 }, metadata: { stats_as_of: '2026-02-30', stats_error: '   ' } });
  ok(bad && bad.statsAsOf === null && bad.partial === false, 'F11: an impossible date / blank error are ignored');
  ok(bad && bad.todayTokens === null && bad.last7Tokens === null && bad.last30Tokens === null, 'F11: no bucket list = unknown day totals (null), not 0');
  const zero = S.normalizeCodexUsage({ stats: { daily_usage_buckets: [] } });
  ok(zero && zero.todayTokens === 0 && zero.last30Tokens === 0, 'F11: an explicit empty list keeps zeros');
}

// ---- F12: request_user_input = waiting ----------------------------------------------
{
  const ask = (call, answered) => parse([meta(now - 9e5, { session_id: 'ask-' + (++n), id: 'a' + n }), ev(now - 8e5, { type: 'task_started' }),
    ri(now - 7e5, Object.assign({ type: 'function_call', arguments: '{}', call_id: 'q1' }, call)),
    ...(answered ? [ri(now - 6e5, { type: 'function_call_output', call_id: 'q1', output: '{}' })] : [])]).conv;
  const c1 = ask({ name: 'request_user_input', namespace: 'message_user' });
  ok(c1 && c1.kind === 'tool_use' && c1.open.join() === 'request_user_input', 'F12: an open request_user_input (namespace message_user) is a waiting tool');
  ok(ask({ name: 'request_user_input' }).open.join() === 'request_user_input', 'F12: ...also without a namespace (older Codex)');
  const c3 = ask({ name: 'request_user_input', namespace: 'message_user' }, true);
  ok(c3.kind === 'tool_result' && c3.open.length === 0, 'F12: answered -> no open call');
  ok(ask({ name: 'request_user_input', namespace: 'mcp__x__' }).open.join() === 'mcp__x__/request_user_input', 'F12: an MCP tool of the same name keeps its namespace (never waiting)');
  ok(ask({ name: 'request_user_input_async', namespace: 'message_user' }).open.join() === 'request_user_input_async', 'F12: the _async variant is not a waiting tool');
}

// ---- G0: web searches ---------------------------------------------------------------
{
  const u = U(1000000, 0, 1000000, 0, 2000000);
  const head = [meta(now - 9e5, { session_id: 'ws', id: 'ws' }), ctx(now - 8e5, 'gpt-5.2')];
  const ws = parse([...head,
    ri(now - 7.9e5, { type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'a' } }),
    ri(now - 7.8e5, { type: 'web_search_call', status: 'completed', action: { type: 'search', queries: ['b', 'c'] } }),
    ri(now - 7.7e5, { type: 'web_search_call', status: 'completed', action: { type: 'open_page', url: 'https://example.com' } }),
    ri(now - 7.6e5, { type: 'web_search_call', status: 'failed', action: { type: 'search', query: 'd' } }),
    tc(now - 7e5, u, u),
    tc(now - 6e5, u, U(2000000, 0, 2000000, 0, 4000000))]);
  const base = parse([...head, tc(now - 7e5, u, u)]);
  ok(ws.entries[0].webSearches === 2 && near(ws.entries[0].cost - base.entries[0].cost, 0.02), 'G0: 2 billed searches = +$0.02 ($10 / 1K; open_page and failed ones not counted)');
  ok(ws.entries[1].webSearches === 0, 'G0: the searches attach to their own response only');
  // DeepSeek through Codex: DeepSeek's own fee, never OpenAI's $10 / 1K.
  const dsAt = (model, at, k) => parse([meta(at - 9e5, { session_id: 'dsw-' + (++n), id: 'dsw' + n, model_provider: 'deepseek' }), ctx(at - 8e5, model),
    ...Array.from({ length: k }, (_, i) => ri(at - 7e5 + i, { type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'q' + i } })),
    tc(at, U(1000, 0, 100, 0, 1100), U(1000, 0, 100, 0, 1100))]).entries[0];
  const dsFee = (model, when) => {
    const at = Date.parse(when), a = dsAt(model, at, 2), b = dsAt(model, at, 0);
    return a && b && a.webSearches === 2 ? a.cost - b.cost : NaN;
  };
  ok(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro'].every((m) => near(dsFee(m, '2026-12-01T12:00:00Z'), 0)),
    'G0: DeepSeek models add no per-call search fee through Codex after 2026-11-18 (got ' + dsFee('deepseek-flash', '2026-12-01T12:00:00Z') + ')');
  ok(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro'].every((m) => near(dsFee(m, '2026-11-10T12:00:00Z'), 0.0015)),
    'G0: ...$0.75 / 1K inside the DeepSeek fee window (2026-10-31 16:00Z .. 11-18 04:00Z)');
  ok(near(dsFee('deepseek-v4-flash', '2026-10-20T12:00:00Z'), 0) && near(dsFee('deepseek-flash', '2026-11-18T04:00:00Z'), 0),
    'G0: ...and none in the free launch period or from the (exclusive) end of the window');
}

// ---- G2: local models ------------------------------------------------------------------
{
  const w0 = warns.length;
  const lc = parse([meta(now - 9e5, { session_id: 'loc', id: 'loc', model_provider: 'ollama' }), tsa(now - 8.9e5, { service_tier: 'priority', model_provider_id: 'ollama' }),
    ctx(now - 8e5, 'gpt-oss:20b'), tc(now - 7e5, U(50000, 0, 5000, 0, 55000), null)]);
  ok(lc.entries.length === 1 && lc.entries[0].cost === 0 && lc.entries[0].costFromSource === true && lc.entries[0].speed === 'standard', 'G2: a Codex --oss (ollama) turn costs $0');
  const cf = path.join(DIR, 'continue/dev_data/0.2.0/tokensGenerated.jsonl');
  fs.mkdirSync(path.dirname(cf), { recursive: true });
  fs.writeFileSync(cf, [
    { name: 'tokensGenerated', timestamp: iso(now - 6e5), data: { model: 'qwen2.5-coder:7b', provider: 'ollama', promptTokens: 1000, generatedTokens: 100 } },
    { name: 'tokensGenerated', timestamp: iso(now - 5e5), data: { model: 'gpt-oss:20b', provider: 'lmstudio', promptTokens: 1000, generatedTokens: 100 } },
    { name: 'tokensGenerated', timestamp: iso(now - 4e5), data: { model: 'claude-sonnet-5', provider: 'anthropic', promptTokens: 1000000, generatedTokens: 100000 } },
  ].map(JSON.stringify).join('\n') + '\n');
  const ct = S.parseContinueFile(cf);
  ok(ct.entries[0].cost === 0 && ct.entries[1].cost === 0, 'G2: Continue + Ollama / LM Studio cost $0 (an Ollama "gpt-oss" is not an OpenAI call)');
  ok(ct.entries[2].cost > 0, 'G2: a paid provider through Continue is still priced');
  ok(!warns.slice(w0).some((x) => /unknown model/.test(x)), 'G2: local models never log as unknown models');
}

console.warn = origWarn;
process.exit(fail);
EOF
mkdir -p "$WORK/unit"
node "$WORK/unit.js" "$ROOT/server.js" "$WORK/unit" || FAIL=1

# =============================================================================
# Part 2 — end to end
# =============================================================================
ok() { if [ "$1" = 1 ]; then echo "PASS  $2"; else echo "FAIL  $2"; FAIL=1; fi; }
jv() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const p=(s.periods||[]).find(x=>x.key==="last30")||{};const M=(m)=>(p.byModel||{})[m]||{messages:0,cost:0};let v;try{v=eval(process.argv[2])}catch(e){v="ERR:"+e.message}process.stdout.write(typeof v==="string"?v:JSON.stringify(v))' "$1" "$2"; }
start_srv() { # port home codexdir [extra env...]
  local port=$1 home=$2 cx=$3; shift 3
  mkdir -p "$home"
  env PULSE_HOME="$home" CODEX_DIR="$cx" "$@" node "$ROOT/server.js" --port "$port" --no-update-check >"$home/srv.log" 2>&1 &
  SRV=$!
  for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/api/health" && break; sleep 0.1; done
}
stop_srv() { [ -n "$SRV" ] && kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""; }

# ---- fixtures for run A ---------------------------------------------------------
CXA=$WORK/cxA
node - "$CXA" "$WORK/continueA" "$HAS_ZSTD" <<'EOF'
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const [cx, cont, hasZstd] = process.argv.slice(2);
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const ep = (ms) => Math.round(ms / 1000);
const U = (i, o) => ({ input_tokens: i, cached_input_tokens: 0, output_tokens: o, reasoning_output_tokens: 0, total_tokens: i + o });
const put = (rel, lines) => { const f = path.join(cx, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, lines.map(JSON.stringify).join('\n') + '\n'); return f; };
const meta = (t, p) => ({ timestamp: iso(t), type: 'session_meta', payload: Object.assign({ cwd: '/p', model_provider: 'openai', cli_version: '0.177.0' }, p) });
const ctx = (t, model) => ({ timestamp: iso(t), type: 'turn_context', payload: { model } });
const tc = (t, u, rl) => ({ timestamp: iso(t), type: 'event_msg', payload: { type: 'token_count', info: u ? { last_token_usage: u, total_token_usage: u } : null, rate_limits: rl || null } });
const ev = (t, p) => ({ timestamp: iso(t), type: 'event_msg', payload: p });
const ri = (t, p) => ({ timestamp: iso(t), type: 'response_item', payload: p });
const D = 'sessions/2026/12/11/';
const T = now - 40 * 60e3;
const main = put(D + 'rollout-2026-12-11T10-00-00-main.jsonl', [meta(T, { session_id: 'm1', id: 'm1' }), ctx(T + 1, 'gpt-5.2'), tc(T + 2, U(1000, 100))]);
// archived: its own thread + a byte-identical copy of the live main rollout
put('archived_sessions/rollout-arch.jsonl', [meta(T, { session_id: 'a1', id: 'a1' }), ctx(T + 1, 'gpt-5.4'), tc(T + 2, U(1000, 100))]);
fs.mkdirSync(path.join(cx, 'archived_sessions'), { recursive: true });
fs.copyFileSync(main, path.join(cx, 'archived_sessions', path.basename(main)));
// guardian: parent + reviewer (same response R1) + a legacy reviewer
const gu = U(10000, 1000);
put(D + 'rollout-parent.jsonl', [meta(T, { session_id: 'p1', id: 'p1' }), ctx(T + 1, 'gpt-5.5'), tc(T + 2, gu),
  ev(T + 3, { type: 'raw_response_completed', response_id: 'R1', guardian: { parent_turn_id: 't', model: 'codex-auto-review' }, token_usage: gu }),
  ev(T + 4, { type: 'raw_response_completed', response_id: 'R2', guardian: { parent_turn_id: 't', model: 'gpt-5.6-luna' }, token_usage: gu }),
  ev(T + 5, { type: 'raw_response_completed', response_id: 'R3', guardian: { parent_turn_id: 't', model: 'gpt-5.3-codex', incomplete_error: true }, token_usage: gu })]);
put(D + 'rollout-reviewer.jsonl', [meta(T, { session_id: 'p1', id: 'g1', parent_thread_id: 'p1', source: { internal: 'guardian' }, cli_version: '0.176.1' }),
  ev(T + 1, { type: 'thread_settings_applied', thread_id: 'g1', thread_settings: { model: 'codex-auto-review', model_provider_id: 'openai', service_tier: 'priority' } }),
  ctx(T + 2, 'codex-auto-review'), tc(T + 3, gu),
  { timestamp: iso(T + 3), type: 'token_usage_record', payload: { thread_id: 'g1', turn_id: 't', session_id: 'p1', root_turn_id: 't', response_id: 'R1', model: 'codex-auto-review', usage: gu, turn_token_usage: gu, thread_token_usage: gu } }]);
// (its own timestamp: a current subagent's key carries the ROOT's session id,
// so it is kept apart from the parent's by the ms timestamp + its own total)
put(D + 'rollout-legacy-guardian.jsonl', [meta(T, { session_id: 'p1', id: 'g2', source: { subagent: { other: 'guardian' } } }), ctx(T + 1, 'gpt-5.4-mini'), tc(T + 7, gu)]);
// local model through Codex --oss
put(D + 'rollout-oss.jsonl', [meta(T, { session_id: 'o1', id: 'o1', model_provider: 'ollama' }), ctx(T + 1, 'gpt-oss:20b'), tc(T + 2, U(50000, 5000))]);
// paginated title + a guardian that must not take it
put(D + 'rollout-pg.jsonl', [meta(T, { session_id: 'pg1', id: 'pg1' }), ctx(T + 1, 'gpt-6-sol'),
  ev(T + 2, { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Refactor  the parser' }] } }), tc(T + 3, U(1000, 100))]);
put(D + 'rollout-a-guard.jsonl', [meta(T - 1, { session_id: 'pg1', id: 'g3', source: { subagent: { other: 'guardian' } } }),
  ev(T, { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'GUARDIAN PROMPT' }] } })]);
// the weekly window in the PRIMARY slot (rate-only line)
put(D + 'rollout-limits.jsonl', [meta(T, { session_id: 'l1', id: 'l1' }), tc(now - 5 * 60e3, null, { primary: { used_percent: 61, window_minutes: 10080, resets_at: ep(now + 86400e3) }, secondary: null })]);
// a live Codex session waiting on a Plan-mode question
put(D + 'rollout-ask.jsonl', [meta(now - 5 * 60e3, { session_id: 'q1', id: 'q1' }), ev(now - 4 * 60e3, { type: 'task_started' }),
  ri(now - 3 * 60e3, { type: 'function_call', name: 'request_user_input', namespace: 'message_user', arguments: '{}', call_id: 'ask1' })]);
// compressed rollouts
if (hasZstd === '1') {
  const z = (rel, lines) => { const f = path.join(cx, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, zlib.zstdCompressSync(Buffer.from(lines.map(JSON.stringify).join('\n') + '\n'))); };
  z(D + 'rollout-z.jsonl.zst', [meta(T, { session_id: 'z1', id: 'z1' }), ctx(T + 1, 'gpt-5.6-terra'), tc(T + 2, U(1000, 100))]);
  const pz = [meta(T, { session_id: 'pz1', id: 'pz1' }), ctx(T + 1, 'gpt-5.6-sol'), tc(T + 2, U(1000, 100))];
  put(D + 'rollout-pz.jsonl', pz); z(D + 'rollout-pz.jsonl.zst', pz);
  const nm = [ctx(T + 1, 'gpt-5.2-codex'), tc(T + 2, U(1000, 100))];
  z(D + 'rollout-nometa.jsonl.zst', nm); put('archived_sessions/rollout-nometa.jsonl', nm);
  fs.writeFileSync(path.join(cx, D + 'rollout-bad.jsonl.zst'), 'definitely not zstd');
}
// Continue + Ollama
const cf = path.join(cont, 'dev_data/0.2.0/tokensGenerated.jsonl');
fs.mkdirSync(path.dirname(cf), { recursive: true });
fs.writeFileSync(cf, JSON.stringify({ name: 'tokensGenerated', timestamp: iso(T), data: { model: 'qwen2.5-coder:7b', provider: 'ollama', promptTokens: 1000, generatedTokens: 100 } }) + '\n');
EOF

HA=$WORK/homeA
start_srv 5132 "$HA" "$CXA" CONTINUE_DIR="$WORK/continueA"
curl -s "http://127.0.0.1:5132/api/summary" > "$WORK/a0.json"
curl -s -o "$WORK/a.json" -w "%{http_code}" "http://127.0.0.1:5132/api/summary" > "$WORK/a.code"
curl -s "http://127.0.0.1:5132/api/statusline" > "$WORK/sl.json"
# PORT pins the fallback too: without a server.json --summary would ask 4747.
SUMOUT=$(env PULSE_HOME="$HA" CODEX_DIR="$CXA" NO_COLOR=1 PORT=5132 node "$ROOT/server.js" --summary 2>&1)
stop_srv
A=$WORK/a.json
ok "$([ "$(cat "$WORK/a.code")" = 200 ] && echo 1)" "A: summary 200 with a corrupt .zst on disk"
ok "$([ "$(jv $A 'M("gpt-5.4").messages')" = 1 ] && echo 1)" "F7: an archived thread's usage is counted"
ok "$([ "$(jv $A 'M("gpt-5.2").messages')" = 1 ] && echo 1)" "F7: the same rollout in sessions/ and archived_sessions/ counts once ($(jv $A 'M("gpt-5.2").messages'))"
ok "$([ "$(jv $A 'M("codex-auto-review").messages')" = 1 ] && [ "$(jv $A 'M("gpt-5.6-luna").messages')" = 1 ] && [ "$(jv $A 'M("gpt-5.3-codex").messages')" = 1 ] && echo 1)" "F4: guardian responses count once each (R1 in both rollouts)"
ok "$([ "$(jv $A 'M("gpt-5.4-mini").messages')" = 1 ] && [ "$(jv $A 'M("gpt-5.5").messages')" = 1 ] && echo 1)" "F4: the parent's own turn and a legacy reviewer still count"
ok "$([ "$(jv $A 'M("gpt-oss:20b").messages===1 && M("gpt-oss:20b").cost===0 && M("qwen2.5-coder:7b").cost===0')" = true ] && echo 1)" "G2: local models (Codex --oss, Continue + Ollama) cost \$0"
ok "$(grep -q 'unknown model "gpt-oss\|unknown model "qwen' "$HA/srv.log" || echo 1)" "G2: ...and never log as unknown models"
ok "$([ "$(jv $A '(s.recentSessions.find(x=>x.sessionId==="pg1")||{}).title')" = "p · Refactor the parser · pg1" ] && echo 1)" "F3: a paginated session is titled by its first prompt ($(jv $A '(s.recentSessions.find(x=>x.sessionId==="pg1")||{}).title'))"
ok "$([ "$(jv $A 's.agentState && s.agentState.byProvider && s.agentState.byProvider.codex')" = waiting ] && echo 1)" "F12: an open request_user_input shows Codex waiting ($(jv $A 'JSON.stringify(s.agentState&&s.agentState.byProvider)'))"
ok "$([ "$(jv $A '(s.codexMeters.buckets.find(b=>b.key==="codex_primary")||{}).label')" = "Codex · weekly" ] && echo 1)" "G1: the primary-slot weekly window is labelled weekly"
ok "$([ "$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).meters.codexWeekly))' "$WORK/sl.json")" = 61 ] && echo 1)" "G1: /api/statusline (status line + tray) gets codexWeekly from the primary slot"
ok "$(echo "$SUMOUT" | grep -q 'codex wk.*61%' && echo 1)" "G1: --summary prints the codex weekly row"
if [ "$HAS_ZSTD" = 1 ]; then
  ok "$([ "$(jv $A 'M("gpt-5.6-terra").messages')" = 1 ] && echo 1)" "F6: a compressed rollout is counted"
  ok "$([ "$(jv $A 'M("gpt-5.6-sol").messages')" = 1 ] && echo 1)" "F6: plain + .zst siblings count once"
  ok "$([ "$(jv $A 'M("gpt-5.2-codex").messages')" = 1 ] && echo 1)" "F6: a meta-less rollout compressed in sessions/ and plain in archived_sessions/ counts once"
  ok "$([ "$(grep -c 'could not decompress' "$HA/srv.log")" = 1 ] && echo 1)" "F6: a corrupt .zst logs one warning across two summaries"
else
  echo "SKIP  F6 e2e: this Node has no zlib zstd"
fi

# ---- run B: an archived rollout that ended mid-tool is never "working" -------------
CXB=$WORK/cxB
node -e '
const fs = require("fs"); const now = Date.now(); const iso = (ms) => new Date(ms).toISOString();
const f = process.argv[1] + "/archived_sessions/rollout-midtool.jsonl";
fs.mkdirSync(require("path").dirname(f), { recursive: true });
fs.writeFileSync(f, [
  { timestamp: iso(now - 4 * 60e3), type: "session_meta", payload: { session_id: "b1", id: "b1", cwd: "/p" } },
  { timestamp: iso(now - 3 * 60e3), type: "event_msg", payload: { type: "task_started" } },
  { timestamp: iso(now - 2 * 60e3), type: "response_item", payload: { type: "function_call", name: "shell", arguments: "{}", call_id: "s1" } },
].map(JSON.stringify).join("\n") + "\n");' "$CXB"
start_srv 5133 "$WORK/homeB" "$CXB"
curl -s "http://127.0.0.1:5133/api/summary" > "$WORK/b.json"
stop_srv
ok "$([ "$(jv "$WORK/b.json" '(s.agentState&&s.agentState.byProvider||{}).codex||"none"')" = none ] && echo 1)" "F7: an archived rollout contributes no live state ($(jv "$WORK/b.json" 'JSON.stringify(s.agentState)'))"
# the same file under sessions/ still reads as working (control)
mkdir -p "$CXB/sessions/2026/12/11"; mv "$CXB/archived_sessions/rollout-midtool.jsonl" "$CXB/sessions/2026/12/11/"
start_srv 5133 "$WORK/homeB" "$CXB"
curl -s "http://127.0.0.1:5133/api/summary" > "$WORK/b2.json"
stop_srv
ok "$([ "$(jv "$WORK/b2.json" '(s.agentState&&s.agentState.byProvider||{}).codex||"none"')" = working ] && echo 1)" "F7: control — the same rollout in sessions/ reads as working"

# ---- runs C-H: the opt-in wham/usage call ------------------------------------------------
cat > "$WORK/mock.js" <<'EOF'
const http = require('http');
const hits = {};
const ep = (ms) => Math.round(ms / 1000);
http.createServer((q, s) => {
  const p = q.url.split('?')[0];
  hits[p] = (hits[p] || 0) + 1;
  if (p === '/count') { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(hits)); return; }
  const good = q.headers.authorization === 'Bearer fake-cx-token' && q.headers['chatgpt-account-id'] === 'acc-test-1';
  const json = (o) => { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
  if (p === '/profiles-ok') {
    if (!good) { s.writeHead(401); s.end('{}'); return; }
    const day = new Date().toISOString().slice(0, 10);
    return json({ stats: { lifetime_tokens: 1234, daily_usage_buckets: [{ start_date: day, tokens: 77 }] },
      metadata: { stats_as_of: day, stats_error: 'sensitive upstream error' }, profile: { display_name: 'Test user', username: 'test.user' } });
  }
  if (p === '/usage-ok') {
    if (!good || q.headers['x-openai-codex-luna-reserve']) { s.writeHead(401); s.end('{}'); return; }
    const now = Date.now();
    return json({ plan_type: 'pro', account_id: 'acct-from-reply', user_id: 'user-from-reply',
      rate_limit: { allowed: true, limit_reached: false,
        primary_window: { used_percent: 63, limit_window_seconds: 18000, reset_after_seconds: 3600, reset_at: ep(now + 3600e3) },
        secondary_window: { used_percent: 21, limit_window_seconds: 604800, reset_after_seconds: 86400, reset_at: ep(now + 86400e3) } },
      credits: { has_credits: true, unlimited: false, balance: '12.5' },
      additional_rate_limits: [{ limit_name: 'GPT-5.2-Codex-Sonic', metered_feature: 'codex_bengalfox', rate_limit: null }],
      rate_limit_reached_type: null, rate_limit_upsell: { headline: 'UPSELL-HEADLINE-XYZ' } });
  }
  if (p === '/usage-null') return json({ plan_type: 'plus', rate_limit: null, credits: null });
  if (p === '/usage-429') { s.writeHead(429, { 'Retry-After': '120' }); s.end('{}'); return; }
  if (p === '/usage-401') { s.writeHead(401); s.end('{}'); return; }
  s.writeHead(404); s.end();
}).listen(+process.argv[2], '127.0.0.1');
EOF
node "$WORK/mock.js" $MOCKP & MOCK=$!
for _ in $(seq 1 40); do curl -s -o /dev/null "http://127.0.0.1:$MOCKP/count" && break; sleep 0.1; done
CXC=$WORK/cxC
mkdir -p "$CXC/sessions/2026/12/11"
printf '{"tokens":{"access_token":"fake-cx-token","account_id":"acc-test-1"}}' > "$CXC/auth.json"
node -e '
const fs = require("fs"); const now = Date.now(); const iso = (ms) => new Date(ms).toISOString(); const ep = (ms) => Math.round(ms/1000);
fs.writeFileSync(process.argv[1] + "/sessions/2026/12/11/rollout-c.jsonl", [
  { timestamp: iso(now - 40 * 60e3), type: "session_meta", payload: { session_id: "c1", id: "c1", cwd: "/p", model_provider: "openai" } },
  { timestamp: iso(now - 30 * 60e3), type: "event_msg", payload: { type: "token_count", info: null,
    rate_limits: { primary: { used_percent: 42, window_minutes: 300, resets_at: ep(now + 3600e3) }, secondary: { used_percent: 11, window_minutes: 10080, resets_at: ep(now + 3 * 86400e3) } } } },
].map(JSON.stringify).join("\n") + "\n");' "$CXC"
poll_limits() { # port out — wait until the limits AND the token-totals calls settled
  for _ in $(seq 1 40); do
    curl -s "http://127.0.0.1:$1/api/summary" > "$2"
    st=$(node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const u=s.codexUsage||{};const l=u.limits;process.stdout.write((l?l.status:"none")+","+(u.status||"none"))' "$2" 2>/dev/null)
    case "$st" in *,loading|loading,*|"") sleep 0.25 ;; *) break ;; esac
  done
  curl -s "http://127.0.0.1:$1/api/summary" > "$2"
}
cxrun() { # port name limits-path [extra env...]
  local port=$1 name=$2 lp=$3; shift 3
  local home=$WORK/home-$name; mkdir -p "$home"
  echo '{"accountMeters": true, "codexAccountUsage": true}' > "$home/config.json"
  start_srv "$port" "$home" "$CXC" PULSE_CODEX_USAGE_API="http://127.0.0.1:$MOCKP/profiles-ok" \
    ${lp:+PULSE_CODEX_LIMITS_API="http://127.0.0.1:$MOCKP/$lp"} PULSE_METERS_API="http://127.0.0.1:$MOCKP/claude-none" "$@"
  poll_limits "$port" "$WORK/$name.json"
  stop_srv
}
cxrun 5134 ok usage-ok
C=$WORK/ok.json
ok "$([ "$(jv $C 's.codexMeters.source')" = account ] && [ "$(jv $C 's.codexMeters.buckets.find(b=>b.key==="codex_primary").pct')" = 63 ] && echo 1)" "F10: a fresher account reading wins (63%, source account; got $(jv $C 'JSON.stringify(s.codexMeters)'))"
ok "$([ "$(jv $C '(()=>{const b=s.codexMeters.buckets.find(b=>b.key==="codex_primary");return b.resetsAt%1000===0&&Math.abs(b.resetsAt-(Date.now()+3600e3))<120e3&&b.windowMinutes===300})()')" = true ] && echo 1)" "F10: resetsAt = reset_at seconds x 1000, window 18000 s = 300 min"
ok "$([ "$(jv $C 's.codexMeters.planType+"|"+s.codexMeters.credits.balance+"|"+s.codexMeters.extra[0].feature+"|"+s.codexUsage.limits.status')" = "pro|12.5|codex_bengalfox|ok" ] && echo 1)" "F10: plan, credits, extra limits, limits.status ok"
ok "$(grep -q 'acct-from-reply\|user-from-reply\|UPSELL-HEADLINE-XYZ\|acc-test-1' "$C" || echo 1)" "F10: account ids (reply + auth.json) and the upsell never reach the payload"
ok "$(grep -q 'fake-cx-token' "$WORK/home-ok/srv.log" "$C" || echo 1)" "F10: the token is never logged or in the payload"
ok "$([ "$(jv $C 's.codexUsage.stats.partial===true && typeof s.codexUsage.stats.statsAsOf==="string" && s.codexUsage.status==="ok"')" = true ] && echo 1)" "F11: partial + statsAsOf on an ok reply"
ok "$(grep -q 'sensitive upstream error\|Test user\|test\.user' "$C" "$WORK/home-ok/srv.log" || echo 1)" "F11: stats_error text and the profile never reach the payload or the log"
cxrun 5135 null usage-null
ok "$([ "$(jv $WORK/null.json 's.codexMeters.source+"|"+s.codexMeters.buckets.find(b=>b.key==="codex_primary").pct+"|"+s.codexMeters.planType')" = "rollout|42|plus" ] && echo 1)" "F10: no windows in the reply -> the rollout stays in charge (42%), plan still read (got $(jv $WORK/null.json 's.codexMeters&&s.codexMeters.source+"|"+JSON.stringify(s.codexMeters.buckets)+"|"+s.codexMeters.planType'))"
cxrun 5136 r429 usage-429
ok "$([ "$(jv $WORK/r429.json 's.codexMeters.source+"|"+s.codexMeters.buckets.find(b=>b.key==="codex_primary").pct+"|"+s.codexUsage.limits.status')" = "rollout|42|rate-limited" ] && echo 1)" "F10: a 429 keeps the rollout reading (rate-limited) (got $(jv $WORK/r429.json 'JSON.stringify(s.codexMeters)+" "+JSON.stringify(s.codexUsage.limits)'))"
cxrun 5137 r401 usage-401
ok "$([ "$(jv $WORK/r401.json 's.codexMeters.source+"|"+s.codexUsage.limits.status')" = "rollout|expired" ] && echo 1)" "F10: a 401 reads as expired, rollout kept (got $(jv $WORK/r401.json 'JSON.stringify(s.codexMeters)+" "+JSON.stringify(s.codexUsage.limits)'))"
B0=$(curl -s "http://127.0.0.1:$MOCKP/count" | node -e 'const h=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(Object.keys(h).filter(k=>k.startsWith("/usage")).reduce((a,k)=>a+h[k],0)))')
# G: a redirected profiles endpoint without a limits URL -> no call at all
cxrun 5138 skip ""
ok "$([ "$(jv $WORK/skip.json 's.codexUsage.limits.status')" = skipped ] && echo 1)" "F10: BURNGLASS_CODEX_USAGE_API without a limits URL skips the call (never the real host)"
# F: legacy consent (accountMeters alone) -> no call
HL=$WORK/home-legacy; mkdir -p "$HL"; echo '{"accountMeters": true}' > "$HL/config.json"
start_srv 5139 "$HL" "$CXC" PULSE_CODEX_USAGE_API="http://127.0.0.1:$MOCKP/profiles-ok" PULSE_CODEX_LIMITS_API="http://127.0.0.1:$MOCKP/usage-ok" PULSE_METERS_API="http://127.0.0.1:$MOCKP/claude-none"
curl -s "http://127.0.0.1:5139/api/summary" > "$WORK/legacy.json"; sleep 1; curl -s "http://127.0.0.1:5139/api/summary" > "$WORK/legacy.json"
stop_srv
B1=$(curl -s "http://127.0.0.1:$MOCKP/count" | node -e 'const h=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(Object.keys(h).filter(k=>k.startsWith("/usage")).reduce((a,k)=>a+h[k],0)))')
ok "$([ "$B0" = "$B1" ] && echo 1)" "F10: the skipped and the legacy-consent runs made no wham/usage request ($B0 -> $B1)"
ok "$([ "$(jv $WORK/legacy.json 's.codexMeters.source')" = rollout ] && echo 1)" "F10: legacy consent still shows the local rollout reading"

echo "---- exit $FAIL"
exit $FAIL
