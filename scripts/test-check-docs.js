'use strict';
// Proves check-docs catches each break it exists for, and passes a clean repo.
const fs = require('fs'); const os = require('os'); const path = require('path'); const assert = require('assert');
const { check } = require('./check-docs');

function repo(files) {
  // Laid out like this machine: the repo beside its siblings, each a git checkout.
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'checkdocs-')), 'repo');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  for (const [p, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), body); }
  return root;
}
const clean = {
  'AGENT_STANDARDS.md': '# Standards\n## 5. Slack\n## 6. QB\n',
  'agent/CLAUDE.md': '# Agent\n## 2b. Rows\nSee AGENT_STANDARDS §6.\n',
  'agent/index.js': "module.exports = { rulesPath: `agent/clients/${c.slug}/CLAUDE.md` };\n// HISTORY.md is history (a comment is fine)\n",
  'agent/clients/acme/pack.js': '', 'agent/clients/acme/CLAUDE.md': '# Acme\n',
  'other/CLAUDE.md': 'Rows go in per `agent/CLAUDE.md` §2b.\n',
};
let n = 0; const t = (name, fn) => { fn(); n++; console.log('  ✓', name); };

t('a clean repo passes', () => assert.deepStrictEqual(check(repo(clean)).fails, []));
t('an oversized CLAUDE.md fails', () => {
  const r = check(repo({ ...clean, 'big/CLAUDE.md': 'x'.repeat(46 * 1024) }));
  assert.ok(r.fails.some((f) => f.startsWith('size: big/CLAUDE.md')));
});
t('a large CLAUDE.md warns, does not fail', () => {
  const r = check(repo({ ...clean, 'mid/CLAUDE.md': 'x'.repeat(31 * 1024) }));
  assert.deepStrictEqual(r.fails, []); assert.ok(r.warns.some((w) => w.includes('mid/CLAUDE.md')));
});
t('a reference to a section that moved fails', () => {
  const r = check(repo({ ...clean, 'other/CLAUDE.md': 'See `agent/CLAUDE.md` §2c.\n' }));
  assert.ok(r.fails.some((f) => f.includes('§2c')));
});
t('a reference to a doc that is gone fails', () => {
  const r = check(repo({ ...clean, 'x.js': '// unused\nconst a = 1; // see gone/CLAUDE.md §1\n' }));
  assert.ok(r.fails.some((f) => f.includes('gone/CLAUDE.md')));
});
t('a standards section that does not exist fails', () => {
  const r = check(repo({ ...clean, 'agent/CLAUDE.md': '# Agent\n## 2b. Rows\nSee AGENT_STANDARDS §5.6.\n' }));
  assert.ok(r.fails.some((f) => f.includes('§5.6')));
});
t('a registered rules file that is missing fails', () => {
  const files = { ...clean }; delete files['agent/clients/acme/CLAUDE.md'];
  assert.ok(check(repo(files)).fails.some((f) => f.startsWith('rules: agent/clients/acme/CLAUDE.md')));
});
t('code that reads a HISTORY.md fails', () => {
  const r = check(repo({ ...clean, 'agent/load.js': "const h = require('fs').readFileSync('HISTORY.md');\n" }));
  assert.ok(r.fails.some((f) => f.startsWith('history: agent/load.js')));
});
t('a worktree checks like its checkout', () => {
  // repo/.claude/worktrees/topic, .git a file naming repo/.git/worktrees/topic; a sibling repo beside repo.
  const home = repo({});
  fs.mkdirSync(path.join(home, '..', 'sibling', '.git'), { recursive: true });
  fs.mkdirSync(path.join(home, '..', 'sibling', 'tool'), { recursive: true });
  fs.writeFileSync(path.join(home, '..', 'sibling', 'tool', 'CLAUDE.md'), '# Tool\n## 3. Runs\n');
  const wt = path.join(home, '.claude', 'worktrees', 'topic');
  for (const [p, body] of Object.entries({ ...clean, 'other/CLAUDE.md': 'See `repo/agent/CLAUDE.md` §2b and `sibling/tool/CLAUDE.md` §3.\n' })) {
    fs.mkdirSync(path.dirname(path.join(wt, p)), { recursive: true }); fs.writeFileSync(path.join(wt, p), body);
  }
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(home, '.git', 'worktrees', 'topic')}\n`);
  assert.deepStrictEqual(check(wt).fails, []);
});
console.log(`check-docs: ${n} passed`);
