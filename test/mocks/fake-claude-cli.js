// A FAKE Claude Code CLI for test/meters-renew.test.sh (never the real one).
// Spawned by the server as `node fake-claude-cli.js <args…>` through the
// BURNGLASS_CLAUDE_CLI_TEST_SCRIPT test hook, or through a claude / claude.cmd
// shim the suite writes. Every call appends one JSON line to
// $FAKE_CLI_DIR/calls.log: {argv, cc, ep, sse (whether CLAUDECODE /
// CLAUDE_CODE_ENTRYPOINT / CLAUDE_CODE_SSE_PORT reached it), cwd, pid}.
// $FAKE_CLI_DIR/mode decides what "renews" the login (= rewrites the FAKE
// credentials file $FAKE_CREDS with a NEW token, sk-test-renew-NEW-<unique>,
// which the mock accepts until the suite revokes it):
//   status  `auth status` renews       print  only `-p` renews
//   never   nothing renews (-p exits 1) sleep  `auth status` hangs 30 s
// It also prints an email-like line to stdout and stderr, which must never
// show up in the server's log.
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const D = process.env.FAKE_CLI_DIR;
fs.appendFileSync(path.join(D, 'calls.log'), JSON.stringify({
  argv: args,
  cc: Object.keys(process.env).some((k) => k.toUpperCase() === 'CLAUDECODE'),
  ep: Object.keys(process.env).some((k) => k.toUpperCase() === 'CLAUDE_CODE_ENTRYPOINT'),
  sse: Object.keys(process.env).some((k) => k.toUpperCase() === 'CLAUDE_CODE_SSE_PORT'),
  cwd: process.cwd(),
  ccd: process.env.CLAUDE_CONFIG_DIR || null,
  key: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "ANTHROPIC_DEFAULT_HAIKU_MODEL"].some((k) => process.env[k] != null),
  pid: process.pid,
}) + '\n');
let mode = 'never';
try { mode = fs.readFileSync(path.join(D, 'mode'), 'utf8').trim(); } catch (_) {}
process.stdout.write('FAKE-CLI-OUTPUT renew-user@example.com\n');
process.stderr.write('FAKE-CLI-STDERR renew-user@example.com\n');
const renew = () => fs.writeFileSync(process.env.FAKE_CREDS, JSON.stringify({
  claudeAiOauth: { accessToken: 'sk-test-renew-NEW-' + Date.now() + '-' + Math.floor(Math.random() * 1e6), refreshToken: 'sk-test-renew-refresh', expiresAt: 9999999999999 },
}));
if (args[0] === '--help') {
  process.stdout.write([
    'Usage: claude [options] [command] [prompt]',
    '',
    'Options:',
    '  --model <model>                       Model for the current session.',
    '  --no-session-persistence              Don\'t save sessions to disk',
    '  -p, --print                           Print response and exit',
    '  --strict-mcp-config                   Only use MCP servers from --mcp-config,',
    '                                        ignoring all other MCP configurations',
    '',
  ].join('\n'));
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  if (mode === 'sleep') {
    setTimeout(() => { fs.writeFileSync(path.join(D, 'done'), '1'); process.exit(0); }, 30000);
    return;
  }
  if (mode === 'status') renew();
  process.exit(0);
}
if (args[0] === '-p') {
  if (mode === 'print' || mode === 'status') renew();
  process.exit(mode === 'never' ? 1 : 0);
}
process.exit(2);
