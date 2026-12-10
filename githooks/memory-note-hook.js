#!/usr/bin/env node
'use strict';
// Claude Code PostToolUse hook (Write|Edit), wired in ~/.claude/settings.json.
// JY 2026-12-09: a rule lives in the repo, never only in Claude's memory (WORKSPACE.md).
// When Claude writes a memory note, remind it — in its own context — that a standing
// rule or decision goes into the repo in the same commit, and the note only points.
// Silent for every other file, and never blocks.
let raw = '';
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let p = '';
  try { const j = JSON.parse(raw); p = (j.tool_input && j.tool_input.file_path) || (j.tool_response && j.tool_response.filePath) || ''; } catch { return; }
  const norm = p.replace(/\\/g, '/').toLowerCase();
  if (!/\/\.claude\/projects\/[^/]+\/memory\//.test(norm) || /\/memory\.md$/.test(norm)) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext:
    'Memory note written. If it records a standing rule or decision (JY telling you how something must work), '
    + 'that rule must also go into the repo in the same commit as the change it governs: the agent\'s own CLAUDE.md, '
    + 'AGENT_STANDARDS.md, the client\'s CLAUDE.md (client facts never in an engine doc), yarms-core/WORKSPACE.md '
    + '(cross-project), or ~/.claude/CLAUDE.md (how JY likes Claude to work). The note keeps only the why and history '
    + 'and ends with "**In the repo:** <path>". No running agent reads memory. Pure context (a prospect, a one-off '
    + 'fact) needs no repo copy.' } }));
});
