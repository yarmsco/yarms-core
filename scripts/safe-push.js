#!/usr/bin/env node
'use strict';
// safe-push — the pre-push check for every Yarms repo on this machine (githooks/pre-push).
// JY 2026-12-09: "how do we set it up so that ... we push changes in a way that keep this
// clean?" Two things went wrong on 2026-12-09 and both are refused here:
//
//  1. A push from the shared checkout carried another session's commits (and deployed
//     them). Each session works in its own worktree (WORKSPACE.md, Git), where every
//     commit on the branch is that session's. A push to main from the shared checkout is
//     refused until the pusher has read the list: SAFE_PUSH_CONFIRM=<short sha of HEAD>.
//  2. A push to a Railway repo while a long agent run is in flight cuts it off once the
//     drain window (900 s) ends. Refused while a portal-dispatched run has been going for
//     over RUN_MINUTES; SAFE_PUSH_SKIP_RUNS=1 to override deliberately.
//
// Git passes "<local ref> <local sha> <remote ref> <remote sha>" lines on stdin.

const { execSync } = require('child_process');
const path = require('path');

const RUN_MINUTES = 10;           // a run this old may outlast the 15-minute drain
const RUN_CHECKED = new Set(['yarms_agents', 'yarms_co_portal']); // runs in agent_dispatch
// Runs on GitHub Actions and reports to the database: a Railway deploy cannot cut it off.
const OFF_RAILWAY = ['build_agent'];
const RAILWAY = new Set(['yarms_agents', 'yarms_co_portal', 'nyfta']);
const ZERO = /^0+$/;

const git = (args) => execSync(`git ${args}`, { encoding: 'utf8' }).trim();

function readStdin() {
  try { return require('fs').readFileSync(0, 'utf8'); } catch { return ''; }
}

function isWorktree() {
  const dir = path.resolve(git('rev-parse --git-dir'));
  const common = path.resolve(git('rev-parse --git-common-dir'));
  return dir !== common;
}

function creds() {
  if (process.env.USAGE_SUPABASE_URL && process.env.USAGE_SUPABASE_SERVICE_KEY) {
    return { url: process.env.USAGE_SUPABASE_URL, key: process.env.USAGE_SUPABASE_SERVICE_KEY };
  }
  try {
    const out = execSync('doppler secrets get USAGE_SUPABASE_URL USAGE_SUPABASE_SERVICE_KEY --plain -p yarms_co_portal -c prd',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/);
    if (out.length === 2) return { url: out[0], key: out[1] };
  } catch { /* fall through */ }
  return null;
}

async function longRuns() {
  const c = creds();
  if (!c) return { unknown: true, rows: [] };
  const since = new Date(Date.now() - RUN_MINUTES * 60000).toISOString();
  const q = `${c.url}/rest/v1/agent_dispatch?select=agent,client,status,claimed_at&status=in.(running,claimed)&agent=not.in.(${OFF_RAILWAY.join(',')})&claimed_at=lt.${since}`;
  try {
    const r = await fetch(q, { headers: { apikey: c.key, Authorization: `Bearer ${c.key}` } });
    if (!r.ok) return { unknown: true, rows: [] };
    return { unknown: false, rows: await r.json() };
  } catch { return { unknown: true, rows: [] }; }
}

async function main() {
  const repo = path.basename(git('rev-parse --show-toplevel').replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, ''));
  const lines = readStdin().split(/\r?\n/).filter(Boolean).map((l) => l.split(' '));
  const toMain = lines.filter(([, localSha, remoteRef]) => /^refs\/heads\/(main|master)$/.test(remoteRef) && !ZERO.test(localSha));
  if (!toMain.length) return 0;

  for (const [, localSha, , remoteSha] of toMain) {
    const range = ZERO.test(remoteSha) ? `-20 ${localSha}` : `${remoteSha}..${localSha}`;
    const commits = git(`log --format="%h  %ar  %s" ${range}`);
    if (!commits) continue;
    const short = localSha.slice(0, 7);

    if (!isWorktree()) {
      const ok = (process.env.SAFE_PUSH_CONFIRM || '').slice(0, 7) === short;
      if (!ok) {
        console.error(`\n✋ safe-push: pushing ${repo} main from the shared checkout. These commits go out (and deploy):\n`);
        console.error(commits.split('\n').map((l) => `   ${l}`).join('\n'));
        console.error(`\n   Another session may own some of them. Work in your own worktree instead`);
        console.error(`   (WORKSPACE.md, Git). If every commit above is yours, push again with`);
        console.error(`   SAFE_PUSH_CONFIRM=${short} git push …\n`);
        return 1;
      }
    }

    if (RUN_CHECKED.has(repo) && process.env.SAFE_PUSH_SKIP_RUNS !== '1') {
      const { unknown, rows } = await longRuns();
      if (unknown) console.error(`⚠️  safe-push: could not read agent_dispatch (Doppler?) — check no long run is in flight.`);
      else if (rows.length) {
        console.error(`\n✋ safe-push: ${rows.length} agent run(s) have been going over ${RUN_MINUTES} min; a deploy now could cut them off:`);
        for (const r of rows) console.error(`   ${r.agent} · ${r.client || '-'} · ${r.status} since ${r.claimed_at}`);
        console.error(`   Wait for them, or push with SAFE_PUSH_SKIP_RUNS=1 if they can safely be cut off.\n`);
        return 1;
      }
    } else if (RAILWAY.has(repo) && !RUN_CHECKED.has(repo)) {
      console.error(`ℹ️  safe-push: ${repo} redeploys on push; its runs are not in agent_dispatch, so check none is mid-run.`);
    }
  }
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error(`⚠️  safe-push: ${e.message} — not blocking.`); process.exit(0); });
