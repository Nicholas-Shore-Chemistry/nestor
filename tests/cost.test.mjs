// cost.mjs on a fixture usage log: 5h and weekly resets inside a run, a gate wait, tag assignment of the
// controller's untagged rows, a queue session shared by two packages, and a missing snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cost, costLine, assignTags, tagMatches, readRows, idleIntervals, windowsOf, splitByWindow, windowReport, windowLines } from '../plugins/nestor/scripts/cost.mjs';

const COST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'nestor', 'scripts', 'cost.mjs');
const T = (dhm) => `2026-11-${dhm.slice(0, 2)}T${dhm.slice(3)}:00.000Z`;
const R5 = (dhm) => T(dhm); // 5h resets_at
const row = (at, o) => ({ at: T(at), session: 'S1', fresh: true, verdict: 'GO', ...o });

// Session S1, package proj-a. 5h window 1 resets 23 Nov 22:00, window 2 at 24 Nov 03:00. Weekly resets 24 Nov 00:00.
//   5h:  window 1  40 -> 45 -> 52 (rise 12; the stale 99 is not fresh and is skipped), window 2 starts at 3, -> 9 (6)
//        = 18 points
//   7d:  week 1  80 -> 81 -> 83 (3), the reading goes down to 0 (new week, weekly_resets_at changed), -> 2 (2) = 5
//   wait: 95 min on the wait row; wall 20:00 to 23:10 = 190 min
const LOG = [
  row('23 20:00', { event: 'spawn:nestor:nestor', five_hour: 40, seven_day: 80, resets_at: R5('23 22:00'), weekly_resets_at: T('24 00:00') }),
  row('23 20:05', { tag: 'proj-a-n1-1a2b', event: 'tick', five_hour: 45, seven_day: 81, resets_at: R5('23 22:00'), weekly_resets_at: T('24 00:00') }),
  row('23 20:10', { tag: 'proj-a-n1-1a2b', event: 'report:general-purpose', five_hour: 99, seven_day: 99, fresh: false, resets_at: R5('23 22:00') }),
  row('23 20:30', { tag: 'proj-a-n1-1a2b', event: 'report:general-purpose', five_hour: 52, seven_day: 83, verdict: 'NO-START', resets_at: R5('23 22:00'), weekly_resets_at: T('24 00:00') }),
  row('23 20:31', { event: 'report:nestor:nestor', five_hour: 52, seven_day: 83, verdict: 'NO-START', resets_at: R5('23 22:00'), weekly_resets_at: T('24 00:00') }),
  row('23 22:06', { event: 'wait', waited_min: 95, five_hour: 3, seven_day: 0, resets_at: R5('24 03:00'), weekly_resets_at: T('01 00:00') }),
  row('23 22:07', { event: 'resume', five_hour: 3, seven_day: 0, resets_at: R5('24 03:00'), weekly_resets_at: T('01 00:00') }),
  row('23 23:00', { tag: 'proj-a-n1-1a2b', event: 'report:general-purpose', five_hour: 9, seven_day: 2, resets_at: R5('24 03:00'), weekly_resets_at: T('01 00:00') }),
  row('23 23:10', { event: 'report:nestor:nestor', five_hour: 9, seven_day: 2, resets_at: R5('24 03:00'), weekly_resets_at: T('01 00:00') }),
];

// Session Q, a queue: proj-b then proj-c. The wait and spawn between them belong to proj-c.
const Q = (at, o) => row(at, { session: 'Q', resets_at: R5('25 12:00'), weekly_resets_at: T('01 00:00'), ...o });
const QUEUE = [
  Q('25 08:00', { event: 'spawn:nestor:nestor', five_hour: 10, seven_day: 20 }),
  Q('25 08:10', { tag: 'proj-b-n1-aaaa', event: 'report:general-purpose', five_hour: 20, seven_day: 22 }),
  Q('25 08:20', { event: 'report:nestor:nestor', five_hour: 25, seven_day: 23 }),
  Q('25 08:21', { event: 'merge', five_hour: 25, seven_day: 23 }),
  Q('25 08:30', { event: 'wait', waited_min: 9, five_hour: 25, seven_day: 23 }),
  Q('25 08:31', { event: 'spawn:nestor:nestor', five_hour: 25, seven_day: 23 }),
  Q('25 08:40', { tag: 'proj-b-a-n1-bbbb', event: 'report:general-purpose', five_hour: 31, seven_day: 24 }),
  Q('25 08:50', { event: 'report:nestor:nestor', five_hour: 33, seven_day: 25 }),
];

test('rises per window across a 5h reset and a weekly reset, wait and wall minutes, agents, verdicts', () => {
  const c = cost({ rows: LOG, sessionId: 'S1', costOf: (s) => (s === 'S1' ? 12.345 : null) });
  assert.equal(c.five_hour_points, 18);
  assert.equal(c.seven_day_points, 5);
  assert.equal(c.wait_min, 95);
  assert.equal(c.wall_min, 190);
  assert.deepEqual(c.agents_by_type, { 'general-purpose': 3, 'nestor:nestor': 1 }); // 2 reports, 1 resume
  assert.equal(c.agents, 4);
  assert.equal(c.no_start, 2);
  assert.equal(c.stop, 0);
  assert.equal(c.usd, 12.35);
  assert.equal(c.usd_per_7d, 2.47);
  assert.equal(c.ratio_5h_7d, 3.6);
  assert.equal(costLine(c), 'cost 5h=18 7d=5 wall=190m wait=95m idle=0m agents=4 (gp 3, nestor 1) usd=12.4 nostart=2');
});

test('--tag takes the controller rows of its package; same numbers as the whole session here', () => {
  const byTag = cost({ rows: LOG, tag: 'proj-a', costOf: () => 12.345 });
  const bySession = cost({ rows: LOG, sessionId: 'S1', costOf: () => 12.345 });
  assert.equal(byTag.rows, LOG.length);
  assert.equal(costLine(byTag), costLine(bySession));
});

test('queue: report and merge rows close the package before them, wait and spawn open the next one', () => {
  const owner = assignTags(QUEUE);
  assert.deepEqual(
    QUEUE.map((r) => owner.get(r)),
    ['proj-b-n1-aaaa', 'proj-b-n1-aaaa', 'proj-b-n1-aaaa', 'proj-b-n1-aaaa', 'proj-b-a-n1-bbbb', 'proj-b-a-n1-bbbb', 'proj-b-a-n1-bbbb', 'proj-b-a-n1-bbbb'],
  );
  const b = cost({ rows: QUEUE, tag: 'proj-b', costOf: () => 9 });
  assert.equal(b.five_hour_points, 15); // 10 -> 25; proj-b-a is not proj-b
  assert.equal(b.seven_day_points, 3);
  assert.equal(b.wait_min, 0);
  assert.equal(b.usd, null, 'the session also ran proj-b-a');
  assert.match(b.notes.join(), /other work packages/);
  const ba = cost({ rows: QUEUE, tag: 'proj-b-a', costOf: () => 9 });
  assert.equal(ba.five_hour_points, 8);
  assert.equal(ba.wait_min, 9);
  assert.match(costLine(ba), /usd=\?/);
});

test('tag matching: full tag, or <project>-<wp> with any -n<k>, never a longer work package name', () => {
  assert.ok(tagMatches('p-gate-n1-7c3e', 'p-gate'));
  assert.ok(tagMatches('p-gate-n12-7c3e', 'p-gate'));
  assert.ok(tagMatches('p-gate-n1-7c3e', 'p-gate-n1-7c3e'));
  assert.ok(!tagMatches('p-gate-a-n1-7c3e', 'p-gate'));
  assert.ok(!tagMatches('p-gate-next-n1-7c3e', 'p-gate'));
  assert.ok(!tagMatches(undefined, 'p-gate'));
});

test('missing snapshot gives usd null and a note; an empty selection gives zeros and a note', () => {
  const c = cost({ rows: LOG, sessionId: 'S1' });
  assert.equal(c.usd, null);
  assert.equal(c.usd_per_7d, null);
  assert.match(c.notes.join(), /snapshot/);
  const none = cost({ rows: LOG, tag: 'nope' });
  assert.equal(none.rows, 0);
  assert.equal(costLine(none), 'cost 5h=0 7d=0 wall=0m wait=0m idle=0m agents=0 usd=?');
  assert.match(none.notes.join(), /no log row/);
});

test('CLI: reads the snapshot from the config dir, skips bad lines, exit 2 on bad arguments', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nestor-cost-'));
  const log = path.join(dir, 'usage-log.jsonl');
  fs.writeFileSync(log, LOG.map((r) => JSON.stringify(r)).join('\n') + '\nnot json\n');
  fs.mkdirSync(path.join(dir, 'ctx-meter'));
  fs.writeFileSync(path.join(dir, 'ctx-meter', 'snapshot-S1.json'), JSON.stringify({ cost: { total_cost_usd: 8.21 } }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir };
  const run = (...args) => spawnSync(process.execPath, [COST, ...args], { env, encoding: 'utf8' });
  assert.equal(readRows(log).length, LOG.length);
  const line = run('--log', log, '--session-id', 'S1');
  assert.equal(line.status, 0);
  assert.equal(line.stdout, 'cost 5h=18 7d=5 wall=190m wait=95m idle=0m agents=4 (gp 3, nestor 1) usd=8.2 nostart=2\n');
  const j = JSON.parse(run('--log', log, '--tag', 'proj-a', '--json').stdout);
  assert.equal(j.usd, 8.21);
  assert.equal(run('--log', log).status, 2, 'neither --tag nor --session-id');
  assert.equal(run('--log', log, '--tag', 'a', '--session-id', 'S1').status, 2);
  assert.equal(run('--log', log, '--session-id', '../x').status, 2);
  const missing = run('--log', path.join(dir, 'none.jsonl'), '--tag', 'a');
  assert.equal(missing.status, 2);
  assert.equal(JSON.parse(missing.stdout).error, 'log_not_found');
  fs.rmSync(dir, { recursive: true, force: true });
});

// P4: idle minutes and the window report. 5h windows A (resets 26 05:00), B (26 12:00, from 07:00), C (26 17:40,
// from 12:40); 05:00 to 07:00 and 12:00 to 12:40 lie in no known window.
// Session W: a keep-warm wait opens at 04:01 (a NO-START report row does not open one), two chunk ends without GO
// (04:31 in A, 05:01 NO-DATA outside), GO at 07:10 in B: 189 min = A 59 + nowin 120 + B 10. W ends at a closed
// spawn gate in B (cold end). The launcher waits 11:30 to 12:40 (B 30, nowin 40). Session V: a fresh
// sub-orchestrator n2 (cold resume) in C, package p-y merged twice (one tagged, one untagged): counted once.
const W = (at, o) => row(at, { session: 'W', resets_at: R5(at < '26 05:00' ? '26 05:00' : '26 12:00'), ...o });
const V = (at, o) => row(at, { session: 'V', resets_at: R5('26 17:40'), ...o });
const IDLE = [
  W('26 03:00', { event: 'spawn:nestor:nestor', five_hour: 20 }),
  W('26 04:00', { event: 'report:nestor:nestor', verdict: 'NO-START', five_hour: 60 }),
  W('26 04:01', { event: 'keepwarm', verdict: 'NO-START', five_hour: 60 }),
  W('26 04:31', { event: 'keepwarm', verdict: 'NO-START', waited_min: 30, five_hour: 60 }),
  W('26 04:31', { event: 'keepwarm', verdict: 'NO-START', five_hour: 60 }),
  W('26 05:01', { event: 'keepwarm', verdict: 'NO-DATA', waited_min: 29, fresh: false, five_hour: null, resets_at: null }),
  W('26 05:01', { event: 'keepwarm', verdict: 'NO-DATA', fresh: false, five_hour: null, resets_at: null }),
  W('26 07:10', { event: 'keepwarm', waited_min: 129, five_hour: 1 }),
  W('26 07:11', { tag: 'p-x-n1-aaaa', event: 'resume', five_hour: 1 }),
  W('26 08:00', { tag: 'p-x-n1-aaaa', event: 'merge', five_hour: 30 }),
  W('26 08:30', { event: 'spawn:nestor:nestor', verdict: 'NO-START', five_hour: 72 }),
  { at: T('26 12:40'), event: 'launcher-wait', start: T('26 11:30'), end: T('26 12:40'), waited_min: 70, verdict: 'NO-START', reason: 'x' },
  V('26 12:40', { event: 'spawn:nestor:nestor', five_hour: 2 }),
  V('26 12:41', { tag: 'p-y-n2-cccc', event: 'resume', five_hour: 2 }),
  V('26 13:00', { tag: 'p-y-n2-cccc', event: 'merge', five_hour: 2 }),
  V('26 13:01', { event: 'merge', five_hour: 2 }),
];

test('idle intervals: non-GO wait, keepwarm or spawn row to the next GO of the session; cold end; launcher rows', () => {
  const iv = idleIntervals(IDLE);
  const m = (i) => (i.end - i.start) / 60_000;
  assert.deepEqual(iv.map((i) => [i.kind, m(i), i.cold_end, i.opened.at]), [
    ['gate', 189, false, T('26 04:01')],
    ['gate', 0, true, T('26 08:30')],
    ['launcher', 70, false, T('26 12:40')],
  ]);
  const wins = windowsOf(IDLE);
  assert.deepEqual(wins.map((w) => [new Date(w.reset).toISOString(), w.peak]), [
    [R5('26 05:00'), 60],
    [R5('26 12:00'), 72],
    [R5('26 17:40'), 2],
  ]);
  assert.deepEqual(splitByWindow([iv[0]], wins).map(({ win, ms }) => [win && win.peak, ms / 60_000]), [[60, 59], [72, 10], [null, 120]]);
});

test('window report: peak, merged packages, gate and launcher waits, keep-warm chunk ends, cold resumes and ends', () => {
  const rep = windowReport(IDLE);
  const base = { merged: 0, gate_wait_min: 0, launcher_wait_min: 0, keepwarm: 0, cold_resumes: 0, cold_ends: 0 };
  assert.deepEqual(rep.windows, [
    { ...base, resets_at: R5('26 05:00'), peak_5h: 60, gate_wait_min: 59, keepwarm: 1 },
    { ...base, resets_at: R5('26 12:00'), peak_5h: 72, merged: 1, gate_wait_min: 10, launcher_wait_min: 30, cold_ends: 1 },
    { ...base, resets_at: R5('26 17:40'), peak_5h: 2, merged: 1, cold_resumes: 1 },
    { ...base, resets_at: null, peak_5h: null, gate_wait_min: 120, launcher_wait_min: 40, keepwarm: 1 },
  ]);
  assert.deepEqual(rep.total, {
    windows: 3, merged: 2, gate_wait_min: 189, gate_waits: 1, launcher_wait_min: 70, nowin_min: 160, keepwarm: 2,
    cold_resumes: 1, cold_ends: 1,
  });
  assert.equal(rep.waits.length, 2, 'the 0-minute cold-end interval is not listed');
  const lines = windowLines(rep).split('\n');
  assert.equal(lines[1], 'window 2026-11-26T12:00Z peak=72 merged=1 wait=10m launcher=30m cold_ends=1');
  assert.equal(lines[3], 'nowin peak=? merged=0 wait=120m launcher=40m keepwarm=1');
  assert.match(lines[4], /^total windows=3 merged=2 wait=189m \(1 waits\) launcher=70m nowin=160m keepwarm=2 /);
});

test('cost line: idle= per session or package, split by window in --json; keepwarm counts as wait; launcher rows ignored', () => {
  const c = cost({ rows: IDLE, sessionId: 'W' });
  assert.equal(c.idle_min, 189);
  assert.equal(c.wait_min, 188);
  assert.deepEqual(c.idle_by_window, [
    { resets_at: R5('26 05:00'), idle_min: 59 },
    { resets_at: R5('26 12:00'), idle_min: 10 },
    { resets_at: null, idle_min: 120 },
  ]);
  assert.match(costLine(c), / wait=188m idle=189m /);
  assert.equal(cost({ rows: IDLE, tag: 'p-x' }).idle_min, 189);
  assert.equal(cost({ rows: IDLE, tag: 'p-y' }).idle_min, 0);
  assert.equal(cost({ rows: IDLE, tag: 'p-y' }).no_start, 0, 'the launcher row is not a package row');
});

test('CLI --windows: text and --json; refuses --tag or --session-id with it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nestor-cost-'));
  const log = path.join(dir, 'usage-log.jsonl');
  fs.writeFileSync(log, IDLE.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const run = (...args) => spawnSync(process.execPath, [COST, ...args], { encoding: 'utf8' });
  const t = run('--log', log, '--windows');
  assert.equal(t.status, 0);
  assert.equal(t.stdout.trim().split('\n').length, 5);
  assert.equal(JSON.parse(run('--log', log, '--windows', '--json').stdout).total.gate_wait_min, 189);
  assert.equal(run('--log', log, '--windows', '--tag', 'p-x').status, 2);
  assert.equal(run('--log', log, '--windows', '--session-id', 'W').status, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});
