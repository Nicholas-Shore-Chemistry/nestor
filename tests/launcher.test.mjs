// tools/launcher (S5): nestor-next reads the gate with --lower-bound and starts the session or waits in the shell.
// Every case runs the script with a fixture config dir; all but the last use --dry-run. A PATH shim stands in for
// claude. Bash tool, so skipped on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cfgDir } from './gate-helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'tools', 'launcher', 'nestor-next.sh');
const skip = process.platform === 'win32' ? 'bash tool' : false;
const MIN = 60_000;
const HOUR = 60 * MIN;

function project() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nestor-next-'));
  fs.mkdirSync(path.join(d, 'orchestration'));
  fs.writeFileSync(path.join(d, 'orchestration', 'QUEUE.md'), '# queue\n');
  return d;
}

function run(snaps, { args = ['--dry-run'], env = {} } = {}) {
  const proj = project();
  const cfg = cfgDir(snaps);
  const bin = path.join(proj, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(proj, 'claude.log');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash\n{ pwd; printf '%s\\n' "$@"; } >"${log}"\n`, { mode: 0o755 });
  const r = spawnSync('bash', [SCRIPT, proj, 'orchestration/QUEUE.md', ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CLAUDE_CONFIG_DIR: cfg,
      ...env,
    },
  });
  return { ...r, proj, log };
}

const decision = (out) => out.match(/decision=(\w+)/)?.[1];
const waitMin = (out) => Number(out.match(/wait_min=(\d+)/)?.[1]);

test('open gate starts at once', { skip }, () => {
  const r = run([{ five: 20 }]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gate GO /);
  assert.equal(decision(r.stdout), 'start');
});

test('stale 5h reading under the line starts at once (the session reads afresh)', { skip }, () => {
  const r = run([{ five: 20, updated: Date.now() - 2 * HOUR }]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gate NO-DATA /);
  assert.equal(decision(r.stdout), 'start');
});

test('stale 5h lower bound that blocks waits until the 5h reset plus 2 minutes', { skip }, () => {
  const reset = Date.now() + 90 * MIN;
  const r = run([{ five: 60, updated: Date.now() - 2 * HOUR, reset }]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gate NO-START .*lower bound/);
  assert.equal(decision(r.stdout), 'wait');
  const w = waitMin(r.stdout);
  assert.ok(w >= 92 && w <= 94, `wait_min ${w}`);
  assert.match(r.stdout, /heartbeat/);
});

test('weekly block waits until the weekly reset (wreset), not the 5h one', { skip }, () => {
  // 7d 93 is over the weekly stop line: no burn-down can lift it before the reset.
  const weekReset = Date.now() + 2 * 24 * HOUR;
  const r = run([{ five: 10, week: 93, updated: Date.now() - 3 * HOUR, reset: Date.now() + HOUR, weekReset }]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gate STOP .*weekly stop/);
  assert.equal(decision(r.stdout), 'wait');
  const w = waitMin(r.stdout);
  assert.ok(w >= 48 * 60 + 2 && w <= 48 * 60 + 4, `wait_min ${w}`);
  const at = Date.parse(r.stdout.match(/start_at=(\S+)/)[1].replace('Z', ':00Z'));
  assert.ok(at >= weekReset + MIN && at <= weekReset + 4 * MIN, r.stdout);
});

test('a weekly start block that burn-down will lift waits until burn-down opens, not the weekly reset', { skip }, () => {
  // 7d 88, 48 h left: the stop line gives 5 points over 88 at 93, reached 19.2 h before the reset.
  const weekReset = Date.now() + 2 * 24 * HOUR;
  const r = run([{ five: 10, week: 88, updated: Date.now() - 3 * HOUR, reset: Date.now() + HOUR, weekReset }]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gate NO-START .*weekly start\); burn-down from /);
  assert.equal(decision(r.stdout), 'wait');
  const w = waitMin(r.stdout);
  assert.ok(w >= 48 * 60 - 1152 + 1 && w <= 48 * 60 - 1152 + 4, `wait_min ${w}`);
});

test('a passed reset starts at once', { skip }, () => {
  const r = run([{ five: 70, updated: Date.now() - 6 * HOUR, reset: Date.now() - 30 * MIN }]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /needs_reading=1/);
  assert.equal(decision(r.stdout), 'start');
});

test('a symlinked script still finds the plugin next to its real file', { skip }, () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nestor-next-link-'));
  fs.symlinkSync(SCRIPT, path.join(d, 'nestor-next'));
  const proj = project();
  const r = spawnSync('bash', [path.join(d, 'nestor-next'), proj, 'orchestration/QUEUE.md', '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: cfgDir([{ five: 20 }]), NESTOR_ROOT: '' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(decision(r.stdout), 'start');
});

test('a start beyond --max-wait-h exits 3 without waiting', { skip }, () => {
  const r = run([{ five: 10, week: 95, weekReset: Date.now() + 3 * 24 * HOUR }], { args: ['--dry-run', '--max-wait-h', '24'] });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /beyond --max-wait-h 24/);
});

test('fast path uses its own lines', { skip }, () => {
  assert.equal(decision(run([{ five: 45 }]).stdout), 'start');
  assert.equal(decision(run([{ five: 45 }], { args: ['--dry-run', '--path', 'fast'] }).stdout), 'wait');
});

test('bad arguments exit 2 before reading the gate', { skip }, () => {
  const proj = project();
  const bad = (args) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8' });
  assert.equal(bad([proj]).status, 2);
  assert.equal(bad([proj, 'orchestration/NOPE.md']).status, 2);
  assert.equal(bad([proj, 'orchestration/QUEUE.md', '--path', 'turbo']).status, 2);
  assert.equal(bad([proj, 'orchestration/QUEUE.md', '--bogus']).status, 2);
  assert.equal(bad([proj, 'orchestration/QUEUE.md', '--max-wait-h', '0']).status, 2);
  assert.equal(bad([proj, 'orchestration/QUEUE.md', '--path']).status, 2);
  fs.writeFileSync(path.join(proj, 'orchestration', 'A B.md'), '# brief\n');
  assert.match(bad([proj, 'orchestration/A B.md']).stderr, /must not contain spaces/);
  const noRoot = bad([proj, 'orchestration/QUEUE.md', '--root', path.join(proj, 'none')]);
  assert.equal(noRoot.status, 2);
  assert.match(noRoot.stderr, /no usage gate/);
});

test('open gate without --dry-run starts claude in the project with /nestor:run and the passed options', { skip }, () => {
  const r = run([{ five: 20 }], { args: ['--', '--plugin-dir', '/x/nestor'] });
  assert.equal(r.status, 0, r.stderr);
  const [cwd, ...argv] = fs.readFileSync(r.log, 'utf8').trim().split('\n');
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(r.proj));
  assert.deepEqual(argv, ['--plugin-dir', '/x/nestor', '/nestor:run orchestration/QUEUE.md']);
});

test('a wait cut short by SIGTERM appends one launcher-wait line to the project usage log', { skip }, async () => {
  const { spawn } = await import('node:child_process');
  const proj = project();
  const cfg = cfgDir([{ five: 70, reset: Date.now() + 90 * MIN }]);
  const child = spawn('bash', [SCRIPT, proj, 'orchestration/QUEUE.md'], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, NESTOR_NEXT_TICK: '1' },
  });
  let out = '';
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no wait decision: ${out}`)), 10_000);
    child.stdout.on('data', (d) => {
      out += d;
      // the trap is set right after the heartbeat line
      if (/heartbeat/.test(out)) clearTimeout(t), setTimeout(() => (child.kill('SIGTERM'), resolve()), 500);
    });
  });
  const code = await new Promise((r) => child.on('exit', (c) => r(c)));
  assert.equal(code, 130);
  const lines = fs.readFileSync(path.join(proj, 'orchestration', 'usage-log.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const row = JSON.parse(lines[0]);
  assert.equal(row.event, 'launcher-wait');
  assert.equal(row.verdict, 'NO-START');
  assert.match(row.reason, /^5h 70% >= 50% \(orch\)/);
  assert.ok(Date.parse(row.end) >= Date.parse(row.start) && row.at === row.end);
  assert.equal(row.waited_min, 0);
});

test('a dry run logs no wait', { skip }, () => {
  const r = run([{ five: 70, reset: Date.now() + 90 * MIN }]);
  assert.equal(decision(r.stdout), 'wait');
  assert.ok(!fs.existsSync(path.join(r.proj, 'orchestration', 'usage-log.jsonl')));
});
