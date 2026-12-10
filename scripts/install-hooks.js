#!/usr/bin/env node
'use strict';
// Point every Yarms repo on this machine at the shared hooks in yarms-core/githooks
// (pre-commit: docs check + the repo's own hook; pre-push: safe-push). core.hooksPath is
// per-clone config, so run this once per machine and after cloning a new repo:
//   node yarms-core/scripts/install-hooks.js            (every git repo beside yarms-core)
//   node yarms-core/scripts/install-hooks.js --check    (report, change nothing)
// Worktrees share their repo's config, so a session's worktree gets the hooks too.
const fs = require('fs'); const path = require('path'); const { execSync } = require('child_process');
const SKIP = new Set(['personal_os']); // kept apart from business tooling
const hooks = path.resolve(__dirname, '..', 'githooks').split(path.sep).join('/');
const parent = path.resolve(__dirname, '..', '..');
const check = process.argv.includes('--check');
let off = 0;
for (const name of fs.readdirSync(parent)) {
  const dir = path.join(parent, name);
  if (SKIP.has(name) || !fs.existsSync(path.join(dir, '.git'))) continue;
  let cur = '';
  try { cur = execSync('git config core.hooksPath', { cwd: dir, encoding: 'utf8' }).trim(); } catch { /* unset */ }
  if (cur === hooks) { console.log(`✓ ${name}`); continue; }
  if (check) { console.log(`✗ ${name} (core.hooksPath = ${cur || 'unset'})`); off++; continue; }
  execSync(`git config core.hooksPath "${hooks}"`, { cwd: dir });
  console.log(`→ ${name}: hooks installed${cur ? ` (was ${cur})` : ''}`);
}
process.exit(check && off ? 1 : 0);
