#!/usr/bin/env node
'use strict';
// check-docs — keeps the documentation structure honest (WORKSPACE.md, "A CLAUDE.md says
// what is true now"; JY 2026-12-09: "how do we set it up so that this structure is
// followed"). Run against one repo: `node yarms-core/scripts/check-docs.js <repo>`.
// Exit 1 on a failure; warnings print but pass.
//
//   size      a CLAUDE.md over FAIL_BYTES fails (over WARN_BYTES warns): it is loaded whole
//             into every session in its folder, so history belongs in HISTORY.md.
//   refs      "<path>/CLAUDE.md §2b" or "AGENT_STANDARDS §6" in code or docs must land on
//             a file that exists and a section it has.
//   rules     an agent's registered rulesPath ('…' or `…/clients/${c.slug}/…`) must exist.
//   history   no code reads a HISTORY.md: it is the record, never an input.
//
// Pure fs, no dependencies, so it runs anywhere (git hook, GitHub Actions) without npm.

const fs = require('fs');
const path = require('path');

const FAIL_BYTES = 45 * 1024;
const WARN_BYTES = 30 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', 'worktrees', 'dist', 'build', 'coverage', '.next']);

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); }
    else if (/\.(js|mjs|cjs|ts|md)$/.test(e.name)) out.push(path.join(dir, e.name));
  }
  return out;
}

// The checkout a root belongs to. A git worktree (`<repo>/.claude/worktrees/<topic>`) has a
// .git FILE naming `<repo>/.git/worktrees/<topic>`; without this the repo's name became the
// topic's and its siblings the worktrees beside it, so every "<repo>/…" reference failed.
function repoHome(root) {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(root, '.git'), 'utf8'));
    const main = m && /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(path.resolve(root, m[1]));
    if (main) return main[1];
  } catch { /* a directory .git, or none: the root is the checkout */ }
  return root;
}

const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');
const isComment = (line) => /^\s*(\/\/|\*|\/\*|#)/.test(line);

// A section id like 2b, 12.3a, 4a: does the doc have a heading or "§id" for it?
function hasSection(text, id) {
  const esc = id.replace(/\./g, '\\.');
  const heading = new RegExp(`^#{1,6}\\s*(§\\s*)?${esc}(?![0-9a-z])`, 'mi');
  const sigil = new RegExp(`§\\s*${esc}(?![0-9a-z])`);
  const bold = new RegExp(`^\\s*(\\*\\*|-\\s*\\*\\*)?${esc}[.)]?\\s`, 'mi');
  return heading.test(text) || sigil.test(text) || bold.test(text);
}

function check(root) {
  root = path.resolve(root);
  const home = repoHome(root);
  // This script and its test hold the patterns as data, not as references.
  // By path in the repo too: a worktree's copies are not the file running.
  const own = new Set([path.resolve(__filename), path.resolve(__dirname, 'test-check-docs.js'),
    path.join(root, 'scripts', 'check-docs.js'), path.join(root, 'scripts', 'test-check-docs.js')]);
  const files = walk(root).filter((f) => !own.has(path.resolve(f)));
  const fails = []; const warns = [];
  const read = (f) => fs.readFileSync(f, 'utf8');

  // size
  for (const f of files.filter((x) => path.basename(x) === 'CLAUDE.md')) {
    const n = fs.statSync(f).size;
    if (n > FAIL_BYTES) fails.push(`size: ${rel(root, f)} is ${(n / 1024).toFixed(0)} KB (limit ${FAIL_BYTES / 1024} KB) — move history to HISTORY.md beside it`);
    else if (n > WARN_BYTES) warns.push(`size: ${rel(root, f)} is ${(n / 1024).toFixed(0)} KB (aim under ${WARN_BYTES / 1024} KB)`);
  }

  // refs
  const refRe = /`?((?:[\w.-]+\/)*CLAUDE\.md|AGENT_STANDARDS(?:\.md)?)`?\s*(?:→\s*)?§\s?([0-9]+[a-z]?(?:\.[0-9]+[a-z]?)*)/g;
  for (const f of files) {
    if (/HISTORY\.md$/.test(f)) continue;
    const lines = read(f).split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const m of line.matchAll(refRe)) {
        let [, target, id] = m;
        if (/^AGENT_STANDARDS/.test(target)) target = 'AGENT_STANDARDS.md';
        if (target === 'CLAUDE.md') continue; // bare: which one is ambiguous
        const own = path.basename(home) + '/';
        if (target.startsWith(own)) target = target.slice(own.length); // "yarms_agents/invoicing/CLAUDE.md" from inside it
        const candidates = [path.join(root, target), path.join(path.dirname(f), target)];
        // AGENT_STANDARDS lives in yarms_agents; other repos cite docs in their siblings
        // ("yarms_agents/…", or an agent folder without the repo name).
        const parent = path.join(home, '..');
        const siblings = fs.existsSync(parent) ? fs.readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(parent, e.name, '.git'))).map((e) => e.name) : [];
        for (const sib of siblings) {
          candidates.push(path.join(parent, target));
          candidates.push(path.join(parent, sib, target));
        }
        const hit = candidates.find((c) => fs.existsSync(c));
        if (!hit) {
          // In CI only this repo is checked out: a path into another repo can't be seen there.
          if (siblings.length || !target.includes('/')) fails.push(`refs: ${rel(root, f)}:${i + 1} cites ${target} §${id}, but ${target} does not exist`);
          continue;
        }
        if (!hasSection(read(hit), id)) fails.push(`refs: ${rel(root, f)}:${i + 1} cites ${target} §${id}, which ${rel(root, hit)} no longer has`);
      }
    });
  }

  // rules
  for (const f of files.filter((x) => /\.(js|mjs|cjs)$/.test(x) && !/\.test\.js$/.test(x))) {
    for (const m of read(f).matchAll(/rulesPath:\s*[`'"]([^`'"]+)[`'"]/g)) {
      const p = m[1];
      if (!p.includes('${')) {
        if (!fs.existsSync(path.join(root, p))) fails.push(`rules: ${rel(root, f)} registers rulesPath ${p}, which does not exist`);
        continue;
      }
      const [base, rest] = p.split(/\/clients\/\$\{[^}]+\}\//);
      if (rest === undefined) continue;
      const clientsDir = path.join(root, base, 'clients');
      if (!fs.existsSync(clientsDir)) { fails.push(`rules: ${rel(root, f)} registers ${p}, but ${base}/clients/ does not exist`); continue; }
      for (const d of fs.readdirSync(clientsDir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
        const dir = path.join(clientsDir, d.name);
        if (!fs.existsSync(path.join(dir, 'pack.js'))) continue; // not a registered client
        if (!fs.existsSync(path.join(dir, rest))) fails.push(`rules: ${base}/clients/${d.name}/${rest} is registered (${rel(root, f)}) but does not exist`);
      }
    }
  }

  // history
  for (const f of files.filter((x) => /\.(js|mjs|cjs|ts)$/.test(x))) {
    read(f).split(/\r?\n/).forEach((line, i) => {
      if (/HISTORY\.md/.test(line) && !isComment(line)) fails.push(`history: ${rel(root, f)}:${i + 1} reads a HISTORY.md — it is the record, never an input`);
    });
  }

  return { fails, warns };
}

module.exports = { check, hasSection, FAIL_BYTES, WARN_BYTES };

if (require.main === module) {
  const roots = process.argv.slice(2);
  if (!roots.length) { console.error('usage: node check-docs.js <repo> [<repo> …]'); process.exit(2); }
  let bad = 0;
  for (const r of roots) {
    const { fails, warns } = check(r);
    const name = path.basename(repoHome(path.resolve(r)));
    for (const w of warns) console.log(`⚠️  ${name}: ${w}`);
    for (const e of fails) console.log(`❌ ${name}: ${e}`);
    if (!fails.length) console.log(`✓ ${name}: docs check passed${warns.length ? ` (${warns.length} warning${warns.length > 1 ? 's' : ''})` : ''}`);
    bad += fails.length;
  }
  process.exit(bad ? 1 : 0);
}
