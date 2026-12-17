#!/usr/bin/env node
/*
 * Release guard: the repo slug baked into server.js must be the repo the
 * release is being built in.
 *
 *   node build/check-release-slug.mjs [--verify-git] [--repo-dir <dir>] [owner/repo] [path/to/server.js]
 *
 * The repo slug defaults to $GITHUB_REPOSITORY (set by GitHub Actions).
 *
 * Why: server.js hard-codes UPDATE_REPO (update check, reach counters, the
 * post-update strip refresh's release-by-tag lookup, the release / repo links)
 * and the three Discord art bases (raw.githubusercontent.com/<slug>/…). After a
 * product rename the new slug resolves only once the GitHub repo itself has
 * been renamed. A release built BEFORE that rename would ship copies whose
 * update check, strip refresh, reach badge and Discord art all 404 until the
 * owner renames the repo. Running in the renamed repo proves the slug exists.
 * Older copies are unaffected either way (they call their own old slug, and
 * GitHub redirects it).
 *
 * The holiday-art base (DISCORD_FESTIVE_ART_BASE) is also PINNED: its ref
 * must be a full 40-hex commit SHA. The source keeps the literal
 * placeholder __FESTIVE_SHA__ until the release manager replaces it with the
 * commit that first holds .github/assets/discord/festive/ — a release built
 * with the placeholder (or any other ref) would ship a presence whose festive
 * art 404s, so that is a failure too.
 *
 * The SHAPE of the ref does not prove the commit holds the art (a typo, or the
 * commit before the art landed, would ship 404 holiday art for years: the base
 * can never be changed for copies already shipped). With --verify-git (release.yml
 * passes it) the guard also checks, with git, that the commit exists (fetching
 * it from origin when the checkout doesn't have it) and holds all thirteen
 * festive files. --repo-dir picks the checkout git runs in (default: the repo
 * this script lives in).
 *
 * Exit 0 = every slug matches and the festive ref is pinned; 1 = a mismatch or a slug that can't be found
 * (printed as a GitHub Actions ::error:: line). Zero dependencies.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
let verifyGit = false;
let repoDir = path.join(here, '..');
const pos = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--verify-git') verifyGit = true;
  else if (argv[i] === '--repo-dir') repoDir = argv[++i] || repoDir;
  else pos.push(argv[i]);
}
const repo = (pos[0] || process.env.GITHUB_REPOSITORY || '').trim();
const serverFile = pos[1] || path.join(here, '..', 'server.js');
const FESTIVE_DIR = '.github/assets/discord/festive/';

function fail(msg) {
  console.log('::error::' + msg);
  process.exit(1);
}

if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
  fail('release slug check: no repository given (pass owner/repo or set GITHUB_REPOSITORY)');
}
let src;
try { src = fs.readFileSync(serverFile, 'utf8'); } catch (e) { fail('release slug check: cannot read ' + serverFile + ': ' + e.message); }

// The required files come from server.js itself (festiveArt('<name>') calls + the
// DISCORD_FESTIVE_EXT constant), so the list can never drift from what is linked.
const festiveExt = /^const DISCORD_FESTIVE_EXT = '(\.[a-z0-9]+)';/m.exec(src);
if (!festiveExt) fail('release slug check: no `const DISCORD_FESTIVE_EXT = \'.ext\';` line in ' + serverFile);
const FESTIVE_FILES = [...new Set([...src.matchAll(/festiveArt\('([a-z0-9-]+)'\)/g)].map((m) => m[1] + festiveExt[1]))];
if (FESTIVE_FILES.length !== 13) fail('release slug check: expected 13 festiveArt(...) files in ' + serverFile + ', found ' + FESTIVE_FILES.length);

const found = [];
let festiveRef = null;
const update = /^const UPDATE_REPO = '([^']+)';/m.exec(src);
if (!update) fail('release slug check: no `const UPDATE_REPO = \'…\';` line in ' + serverFile);
found.push(['UPDATE_REPO', update[1]]);
for (const name of ['DISCORD_DEFAULT_ART_BASE', 'DISCORD_EXTRA_ART_BASE', 'DISCORD_FESTIVE_ART_BASE']) {
  const m = new RegExp('^const ' + name + " = 'https://raw\\.githubusercontent\\.com/([^/']+/[^/']+)/([^/']+)/", 'm').exec(src);
  if (!m) fail('release slug check: no raw.githubusercontent.com `const ' + name + '` in ' + serverFile);
  found.push([name, m[1]]);
  if (name === 'DISCORD_FESTIVE_ART_BASE') {
    if (!/^[0-9a-f]{40}$/.test(m[2])) {
      fail('release slug check: DISCORD_FESTIVE_ART_BASE still points at "' + m[2] + '", not a full 40-hex commit SHA. '
        + 'Replace the placeholder with the full commit that first holds .github/assets/discord/festive/, then dispatch the release again.');
    }
    festiveRef = m[2];
  }
}
if (verifyGit) {
  const git = (...a) => execFileSync('git', a, { cwd: repoDir, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true });
  const has = (spec) => { try { git('cat-file', '-e', spec); return true; } catch { return false; } };
  if (!has(festiveRef + '^{commit}')) {
    try { git('fetch', '--depth=1', 'origin', festiveRef); }
    catch (e) { fail('release slug check: the holiday-art commit ' + festiveRef + ' is not in this checkout and cannot be fetched from origin ('
      + String(e.stderr || e.message).trim().split('\n')[0] + '). Push it, or fix the SHA in DISCORD_FESTIVE_ART_BASE.'); }
    if (!has(festiveRef + '^{commit}')) fail('release slug check: the holiday-art commit ' + festiveRef + ' does not exist. Fix the SHA in DISCORD_FESTIVE_ART_BASE.');
  }
  const missing = FESTIVE_FILES.filter((f) => !has(festiveRef + ':' + FESTIVE_DIR + f));
  if (missing.length) {
    fail('release slug check: commit ' + festiveRef + ' does not hold ' + FESTIVE_DIR + ' ' + missing.join(', ')
      + ' — the pinned holiday-art links would 404. Pin the commit that first holds all ' + FESTIVE_FILES.length + ' files.');
  }
}
// GitHub slugs are case-insensitive; compare that way, report as written.
const bad = found.filter(([, slug]) => slug.toLowerCase() !== repo.toLowerCase());
if (bad.length) {
  fail('release slug check: this release is built in ' + repo + ' but server.js uses '
    + bad.map(([n, s]) => n + ' = ' + s).join(', ')
    + '. Rename the GitHub repo first (or fix the slug), then dispatch the release again.');
}
console.log('release slug check: ' + found.map(([n]) => n).join(', ') + ' all = ' + repo
  + (verifyGit ? '; holiday art commit ' + festiveRef.slice(0, 12) + ' holds all ' + FESTIVE_FILES.length + ' files' : ''));
