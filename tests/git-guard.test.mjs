import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { blanketStaging, decide } from '../plugins/nestor/scripts/git-guard.mjs';

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'nestor', 'scripts', 'git-guard.mjs');
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const denied = (out) => out?.hookSpecificOutput?.permissionDecision === 'deny';

test('blanket git add forms are found', () => {
  for (const c of [
    'git add -A',
    'git add --all',
    'git add -u',
    'git add --update',
    'git add .',
    'git add ./',
    "git add '.'",
    'git add -- .',
    'git add :/',
    'git add ":(top)"',
    'git add *',
    'git add -f secrets.env',
    'git add --force x',
    'git add -Av',
    'git add --no-ignore-removal',
    'git stage -A',
    'git -C /some/dir add -A',
    'git -c core.x=1 --no-pager add .',
    'git --git-dir=/x/.git --work-tree /x add -A',
    'GIT_DIR=x git add -A',
    'npm test && git add -A',
    'echo hi; git add .',
    'true || git add -u',
    '/usr/bin/git add -A',
  ])
    assert.ok(blanketStaging(c), c);
});

test('blanket git commit forms are found', () => {
  for (const c of ['git commit -a -m x', 'git commit --all -m x', 'git commit -am x', 'git commit -vam x', 'git -C d commit -a'])
    assert.ok(blanketStaging(c), c);
});

test('staging and committing by name passes', () => {
  for (const c of [
    'git add src/a.ts tests/a.test.ts',
    'git -C /home/x/pm-toolkit add tools/browser.mjs orchestration/HANDOFF-wp-T4.md',
    'git add -- src/a.ts',
    'git add src/',
    'git add -p src/a.ts',
    'git add -N new.ts',
    "git commit -m 'add -A was bad' -m 'paragraph -a'",
    'git commit -m x',
    'git commit -F msg.txt',
    'git commit --amend --no-edit',
    'git commit -C HEAD',
    'git status',
    'git log --all',
    'git stash -u',
    'node tools/x.mjs -A .',
    'echo git add -A',
    "grep -n 'git add -A' README.md",
    '',
  ])
    assert.equal(blanketStaging(c), null, c);
});

test('decide denies only Bash calls with blanket staging, for any agent', () => {
  assert.ok(denied(decide(bash('git add -A'))));
  assert.ok(denied(decide({ ...bash('git commit -am x'), agent_type: 'nestor:worker' })));
  assert.match(decide(bash('git add .')).hookSpecificOutput.permissionDecisionReason, /by name/);
  assert.equal(decide(bash('git add a.ts')), null);
  assert.equal(decide({ tool_name: 'Write', tool_input: { content: 'git add -A' } }), null);
  assert.equal(decide(null), null);
});

test('runs as a hook: deny JSON on stdout, nothing for a plain add, nothing on bad input', () => {
  const run = (input) => spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8' });
  const out = run(JSON.stringify(bash('git -C /x add -A')));
  assert.equal(out.status, 0);
  assert.ok(denied(JSON.parse(out.stdout)));
  assert.equal(run(JSON.stringify(bash('git add a.ts'))).stdout, '');
  assert.equal(run('not json').stdout, '');
});
