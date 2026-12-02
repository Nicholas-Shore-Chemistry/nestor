// A1: weekly burn-down, the 5h late window, the pace fields and their path through evaluate(), --wait and the spawn guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { briefLine, effectiveLines, evaluate, waitLoop } from '../plugins/nestor/scripts/usage-gate.mjs';
import { DEFAULTS, mergeConfig } from '../plugins/nestor/scripts/lib/nestor-config.mjs';
import { cfgDir, writeSnaps } from './gate-helpers.mjs';

const H = 3600_000;
const M = 60_000;
const NOW = Date.UTC(2026, 10, 29, 20, 23);
const OFF = mergeConfig({ weekly: { burnDown: { enabled: false } }, fiveHour: { lateMin: 0 } });
const week = (pct, hoursLeft) => ({ pct, reset: NOW + hoursLeft * H });
const five = (pct, minLeft) => ({ pct, reset: NOW + minLeft * M });
const lines = (w, f, o = {}) => effectiveLines(o.config ?? DEFAULTS, w, f, NOW, o.pathway);
const dirWith = (snaps, now = NOW) => writeSnaps(fs.mkdtempSync(path.join(os.tmpdir(), 'ubd-')), snaps, now);
const ev = (dir, o = {}) => evaluate({ pathway: 'slow', action: 'orch', now: NOW, dir, config: DEFAULTS, ...o });

test('effectiveLines: the weekly table of the brief', () => {
  const far = lines(week(86, 40), five(20, 180));
  assert.equal(far.burnDown, false, '40 h left: off');
  assert.deepEqual([far.lines.weekly_start, far.lines.weekly_stop], [85, 92]);

  const on = lines(week(86, 30), five(20, 180));
  assert.equal(on.burnDown, true, '30 h left, 7d 86: on');
  assert.deepEqual([on.lines.weekly_start, on.lines.weekly_stop], [92, 92], 'orch may start up to the stop line');

  const thin = lines(week(89, 30), five(20, 180));
  assert.equal(thin.burnDown, false, 'headroom 3 < 5');
  assert.equal(thin.lines.weekly_start, 85);

  assert.equal(lines(week(80, 12), null).lines.weekly_stop, 94.5);
  assert.equal(lines(week(80, 1), null).lines.weekly_stop, 96.8);
  assert.equal(lines(week(80, 0.001), null).lines.weekly_stop, 97);
  assert.equal(lines(week(80, 24), null).lines.weekly_stop, 92, 'stop rises only below 24 h');

  const dis = lines(week(86, 30), five(58, 30), { config: OFF });
  assert.deepEqual([dis.burnDown, dis.lateWindow], [false, false]);
  assert.deepEqual(dis.lines, { orch: 50, worker: 65, opus: 55, stop: 80, weekly_start: 85, weekly_stop: 92 });
});

test('effectiveLines: boundaries at burnDown.hours, minHeadroom and the pace clamp', () => {
  assert.equal(lines(week(87, 36), null).burnDown, true, 'exactly 36 h left: on');
  assert.equal(lines(week(87, 36.01), null).burnDown, false, 'just over 36 h: off');
  assert.equal(lines(week(87, 30), null).burnDown, true, 'headroom exactly 5: on');
  assert.equal(lines(week(87.1, 30), null).burnDown, false, 'headroom 4.9: off');
  assert.equal(lines(week(50, 200), null).pacePct, 0, 'more than a week left clamps to 0');
});

test('effectiveLines: opensAt, when an off burn-down will open before the reset', () => {
  assert.equal(lines(week(86, 40), null).opensAt, NOW + 4 * H, 'headroom against weekly.stop: at burnDown.hours');
  // 7d 88 needs a stop line of 93: reached 19.2 h before the reset (minute-floored)
  assert.equal(lines(week(88, 30), null).opensAt, NOW + 30 * H - 1152 * M);
  assert.equal(lines(week(93, 30), null).opensAt, null, 'needs 98 > stopMax: never');
  assert.equal(lines(week(86, 30), null).opensAt, null, 'already on');
  assert.equal(lines(week(86, 40), null, { config: OFF }).opensAt, null, 'disabled');
});

test('evaluate: a weekly NO-START that burn-down will lift names the opening time as resets_at', () => {
  const r = ev(dirWith([{ five: 20, week: 86, weekReset: NOW + 40 * H }]));
  assert.equal(r.verdict, 'NO-START');
  assert.equal(r.resets_at, new Date(NOW + 4 * H).toISOString());
  assert.equal(r.wait_min, 240);
  assert.equal(r.weekly_resets_at, new Date(NOW + 40 * H).toISOString(), 'weekly_resets_at stays the reset');
  assert.match(r.reason, /burn-down from 2026-11-30T00:23Z/);
  // both blocking: the later of 5h reset and burn-down opening
  const both = ev(dirWith([{ five: 60, week: 86, reset: NOW + 5 * H, weekReset: NOW + 40 * H }]));
  assert.equal(both.resets_at, new Date(NOW + 5 * H).toISOString());
  assert.equal(ev(dirWith([{ five: 20, week: 86, weekReset: NOW + 40 * H }]), { config: OFF }).wait_min, 40 * 60);
});

test('effectiveLines: headroom is measured against the raised stop line', () => {
  // 12 h left: stop 94.5. 7d 89 has 5.5 points: on (against weekly.stop 92 it would have 3).
  assert.equal(lines(week(89, 12), null).burnDown, true);
  assert.equal(lines(week(89, 12), null).lines.weekly_start, 94.5);
  assert.equal(lines(week(90, 12), null).burnDown, false);
});

test('effectiveLines: the 5h late window raises start lines to stop - lateMarginPct, never lowers them', () => {
  const late = lines(week(40, 100), five(58, 30));
  assert.equal(late.lateWindow, true);
  assert.deepEqual(late.lines, { orch: 70, worker: 70, opus: 70, stop: 80, weekly_start: 85, weekly_stop: 92 });
  const early = lines(week(40, 100), five(58, 60));
  assert.equal(early.lateWindow, false);
  assert.equal(early.lines.orch, 50);
  assert.equal(lines(week(40, 100), five(58, 40)).lateWindow, true, 'at lateMin exactly');
  const fast = lines(week(40, 100), five(58, 30), { pathway: 'fast' });
  assert.deepEqual([fast.lines.orch, fast.lines.worker, fast.lines.stop], [60, 60, 70]);
  const hi = mergeConfig({ fiveHour: { lateMarginPct: 40 } });
  assert.equal(lines(week(40, 100), five(58, 30), { config: hi }).lines.worker, 65, 'static line kept when higher');
});

test('effectiveLines: pace and hours left; a passed or missing weekly window gives nulls', () => {
  const r = lines(week(50, 30), null);
  assert.equal(r.hoursLeft, 30);
  assert.equal(r.pacePct, Math.round(92 * (1 - 30 / 168)));
  assert.equal(lines(week(50, 168), null).pacePct, 0);
  for (const w of [null, { pct: null, reset: null, passed: true }, week(50, -1)]) {
    const n = lines(w, null);
    assert.deepEqual([n.hoursLeft, n.pacePct, n.burnDown], [null, null, false], JSON.stringify(w));
  }
});

test('evaluate: burn-down opens new work packages above weekly.start', () => {
  const d = dirWith([{ five: 20, week: 86, weekReset: NOW + 30 * H }]);
  const r = ev(d);
  assert.equal(r.verdict, 'GO', r.reason);
  assert.equal(r.burn_down, true);
  assert.equal(r.weekly_hours_left, 30);
  assert.equal(r.weekly_pace_pct, 76);
  assert.deepEqual(r.lines, { orch: 50, worker: 65, opus: 55, stop: 80, weekly_start: 92, weekly_stop: 92 });
  assert.match(r.reason, /7d 86% < 92% \(weekly start, burn-down\)/);
  assert.equal(ev(d, { config: OFF }).verdict, 'NO-START');
  assert.equal(ev(dirWith([{ five: 20, week: 86, weekReset: NOW + 40 * H }])).verdict, 'NO-START');
});

test('evaluate: the raised stop line holds after burn-down closes, for every action', () => {
  const d = dirWith([{ five: 20, week: 93, weekReset: NOW + 12 * H }]);
  for (const action of ['worker', 'opus']) assert.equal(ev(d, { action }).verdict, 'GO', action);
  const orch = ev(d);
  assert.equal(orch.verdict, 'NO-START', 'headroom 1.5 < 5: no new work package');
  assert.equal(orch.burn_down, false);
  assert.equal(ev(dirWith([{ five: 20, week: 95, weekReset: NOW + 12 * H }]), { action: 'worker' }).verdict, 'STOP');
});

test('evaluate: late window, 5h at 58 with 30 min to the reset is GO for orch, with 60 min NO-START', () => {
  const r = ev(dirWith([{ five: 58, reset: NOW + 30 * M }]));
  assert.equal(r.verdict, 'GO', r.reason);
  assert.equal(r.late_window, true);
  assert.match(r.reason, /5h 58% < 70% \(late window\)/);
  const n = ev(dirWith([{ five: 58, reset: NOW + 60 * M }]));
  assert.equal(n.verdict, 'NO-START');
  assert.equal(n.late_window, false);
  // the stop line and killWorkers do not move
  assert.equal(ev(dirWith([{ five: 80, reset: NOW + 10 * M }]), { action: 'worker' }).verdict, 'STOP');
});

test('evaluate: 5h off branch uses the burn-down weekly lines and never a late window', () => {
  const cfg = mergeConfig({ gate: { fiveHour: { enabled: false } } });
  const rl = { five_hour: { used_percentage: 58, resets_at: new Date(NOW + 30 * M).toISOString() } };
  const snap = (pct, h) => ({ rate_limits: { ...rl, seven_day: { used_percentage: pct, resets_at: new Date(NOW + h * H).toISOString() } } });
  const r = ev(dirWith([snap(86, 30)]), { config: cfg });
  assert.equal(r.verdict, 'GO', r.reason);
  assert.equal(r.burn_down, true);
  assert.equal(r.late_window, false);
  assert.match(r.reason, /\(burn-down, 5h off\)/);
  assert.equal(ev(dirWith([snap(86, 40)]), { config: cfg }).verdict, 'NO-START');
});

test('every result carries the fields; gate off and ERROR give nulls', () => {
  const r = ev(dirWith([{ five: 20, week: 40 }]));
  for (const k of ['weekly_hours_left', 'weekly_pace_pct', 'burn_down', 'late_window', 'lines']) assert.ok(k in r, k);
  assert.equal(r.burn_down, false);
  const off = ev(dirWith([{ five: 20 }]), { config: mergeConfig({ gate: { enabled: false } }) });
  assert.deepEqual([off.lines, off.burn_down, off.late_window, off.weekly_hours_left], [null, false, false, null]);
  assert.equal(ev(dirWith([{ five: 20 }]), { action: 'boss' }).lines, null);
});

test('briefLine adds bd=1 and late=1 only when true, after now=', () => {
  const base = { verdict: 'GO', five_hour: 58, seven_day: 86, resets_at: null, wait_min: 30, kill_workers: false };
  const now = '2026-11-29T20:23:00.000Z';
  assert.equal(briefLine({ ...base, burn_down: false, late_window: false }, now).includes('bd='), false);
  assert.match(briefLine({ ...base, burn_down: true, late_window: true }, now), / now=2026-11-29T20:23Z bd=1 late=1$/);
  assert.match(briefLine({ ...base, burn_down: true }, now), / now=2026-11-29T20:23Z bd=1$/);
});

// --wait polls evaluate(): it must return GO when burn-down opens or the late window starts, not only at a reset.
// Fake clock; each poll rewrites the snapshot, as a statusline refresh does in a waiting session.
async function fakeWait({ snap, pollMin, maxMin = 600 }) {
  let clock = NOW;
  const dir = dirWith([snap(clock)], clock);
  const check = () => evaluate({ pathway: 'slow', action: 'orch', now: clock, dir, config: DEFAULTS });
  const deps = {
    nowMs: () => clock,
    started: clock,
    sleep: async (ms) => {
      clock += ms;
      writeSnaps(dir, [snap(clock)], clock);
    },
    inhibitor: async () => ({ state: 'off', release() {} }),
    tracker: { beforePoll() {}, afterPoll() {}, sleptMin: () => 0 },
    onSignals: () => () => {},
  };
  const a = { maxWaitMin: maxMin, pollSec: pollMin * 60 };
  return waitLoop({ first: check(), check, a, headless: false, config: DEFAULTS, deps });
}

test('--wait returns GO when burn-down opens, long before the weekly reset', async () => {
  // weekly reset 36 h 25 min ahead, 7d 86: NO-START until 36 h are left.
  const weekReset = NOW + 36 * H + 25 * M;
  const { res, code } = await fakeWait({ snap: () => ({ five: 20, week: 86, reset: NOW + 4 * H, weekReset }), pollMin: 10 });
  assert.equal(code, 0);
  assert.equal(res.verdict, 'GO');
  assert.equal(res.burn_down, true);
  assert.equal(res.waited_min, 30);
});

test('--wait returns GO when the 5h late window starts, before the 5h reset', async () => {
  const { res, code } = await fakeWait({ snap: () => ({ five: 58, reset: NOW + 65 * M }), pollMin: 10 });
  assert.equal(code, 0);
  assert.equal(res.verdict, 'GO');
  assert.equal(res.late_window, true);
  assert.equal(res.waited_min, 30);
});

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'nestor', 'scripts', 'spawn-guard.mjs');

test('spawn guard uses the same lines: a sub-orchestrator spawn passes in burn-down, is denied without it', () => {
  const spawn = (base) =>
    spawnSync(process.execPath, [GUARD], {
      input: JSON.stringify({
        tool_name: 'Agent',
        tool_input: { prompt: 'NESTOR-RUN: demo PATHWAY: slow\nNESTOR-TAG: demo-wp1\ngo', subagent_type: 'nestor:nestor' },
      }),
      env: { ...process.env, CLAUDE_CONFIG_DIR: base },
      encoding: 'utf8',
    }).stdout;
  const snaps = [{ five: 20, week: 86, weekReset: Date.now() + 30 * H }];
  assert.equal(spawn(cfgDir(snaps)), '', 'burn-down on: allowed');
  assert.match(spawn(cfgDir(snaps, JSON.stringify({ weekly: { burnDown: { enabled: false } } }))), /"permissionDecision":"deny"/);
});
