#!/usr/bin/env node
/*
 * Release guard: the repo slug baked into server.js must be the repo the
 * release is being built in.
 *
 *   node build/check-release-slug.mjs [owner/repo] [path/to/server.js]
 *
 * The repo slug defaults to $GITHUB_REPOSITORY (set by GitHub Actions).
 *
 * Why: server.js hard-codes UPDATE_REPO (update check, reach counters, the
 * post-update strip refresh's release-by-tag lookup, the release / repo links)
 * and the two Discord art bases (raw.githubusercontent.com/<slug>/…). After a
 * product rename the new slug resolves only once the GitHub repo itself has
 * been renamed. A release built BEFORE that rename would ship copies whose
 * update check, strip refresh, reach badge and Discord art all 404 until the
 * owner renames the repo. Running in the renamed repo proves the slug exists.
 * Older copies are unaffected either way (they call their own old slug, and
 * GitHub redirects it).
 *
 * Exit 0 = every slug matches; 1 = a mismatch or a slug that can't be found
 * (printed as a GitHub Actions ::error:: line). Zero dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = (process.argv[2] || process.env.GITHUB_REPOSITORY || '').trim();
const serverFile = process.argv[3] || path.join(here, '..', 'server.js');

function fail(msg) {
  console.log('::error::' + msg);
  process.exit(1);
}

if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
  fail('release slug check: no repository given (pass owner/repo or set GITHUB_REPOSITORY)');
}
let src;
try { src = fs.readFileSync(serverFile, 'utf8'); } catch (e) { fail('release slug check: cannot read ' + serverFile + ': ' + e.message); }

const found = [];
const update = /^const UPDATE_REPO = '([^']+)';/m.exec(src);
if (!update) fail('release slug check: no `const UPDATE_REPO = \'…\';` line in ' + serverFile);
found.push(['UPDATE_REPO', update[1]]);
for (const name of ['DISCORD_DEFAULT_ART_BASE', 'DISCORD_EXTRA_ART_BASE']) {
  const m = new RegExp('^const ' + name + " = 'https://raw\\.githubusercontent\\.com/([^/']+/[^/']+)/", 'm').exec(src);
  if (!m) fail('release slug check: no raw.githubusercontent.com `const ' + name + '` in ' + serverFile);
  found.push([name, m[1]]);
}
// GitHub slugs are case-insensitive; compare that way, report as written.
const bad = found.filter(([, slug]) => slug.toLowerCase() !== repo.toLowerCase());
if (bad.length) {
  fail('release slug check: this release is built in ' + repo + ' but server.js uses '
    + bad.map(([n, s]) => n + ' = ' + s).join(', ')
    + '. Rename the GitHub repo first (or fix the slug), then dispatch the release again.');
}
console.log('release slug check: ' + found.map(([n]) => n).join(', ') + ' all = ' + repo);
