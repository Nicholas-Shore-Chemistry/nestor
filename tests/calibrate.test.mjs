// calibrate.mjs on a fixture log and fixture transcripts reproduces hand-computed numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  weighted,
  inferType,
  buildIntervals,
  fitRate,
  fitRateByModel,
  fitReadWeight,
  weightedParts,
  burnStats,
  familyOf,
  calibrate,
  median,
  p90,
  readingsFrom,
} from '../plugins/nestor/scripts/calibrate.mjs';

const CAL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'nestor', 'scripts', 'calibrate.mjs');
const T = (hhmm) => `2026-11-10T${hhmm}:00.000Z`;
const RESET = T('12:00');

const asst = (id, ts, usage, model = 'claude-opus-5-5') => ({
  type: 'assistant',
  ...(ts ? { timestamp: ts } : {}),
  message: { id, model, usage },
});
const user = (content) => ({ type: 'user', message: { role: 'user', content } });
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

// Hand-computed weighted token-equivalents (weights 1 / 0.1 / 1.25 / 2 / 5):
//   main m1 10:00:30  in 1000, out 100                       -> 1000 + 500            =   1 500
//   a1   A  10:05     in 10, write 20000 (no split, 1h), out 1000 -> 10 + 40000 + 5000 =  45 010 (first line out 10 is superseded)
//   w1      10:10     in 53490                              ->                          53 490
//   main m2 10:20     write 200000, split 1h                ->                         400 000
//   interval 1 (10:00, 10:25]: 500 000 = 0.5 Mtok, 10% -> 15% = 5 points  => 10 %/Mtok
//   a1   B  10:40     in 10, read 20000, write 5000, out 2000 -> 10 + 2000 + 10000 + 10000 = 22 010
//   main m3 10:45     in 277990                             ->                         277 990
//   interval 2 (10:25, 10:49]: 300 000 = 0.3 Mtok, 15% -> 18% = 3 points  => 10 %/Mtok
//   g1      (no timestamp) in 5000                          -> left out of the fit, burn 5000
// Fit: k = (0.5·5 + 0.3·3) / (0.25 + 0.09) = 10, residual 0.
// Burn at k = 10: sub-orchestrator a1 67 020 -> 0.670; worker w1 53 490 -> 0.535; grunt g1 5 000 -> 0.05.
function fixture({ foreignAt = null } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nestor-cal-'));
  const proj = path.join(base, 'projects', 'proj-x');
  const sub = path.join(proj, 'S1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(
    path.join(proj, 'S1.jsonl'),
    jsonl([
      user('/nestor:run brief.md'),
      asst('m1', '2026-11-10T10:00:30.000Z', { input_tokens: 1000, output_tokens: 100 }),
      asst('m2', T('10:20'), {
        input_tokens: 0,
        cache_creation_input_tokens: 200000,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 200000 },
        output_tokens: 0,
      }),
      asst('m3', T('10:45'), { input_tokens: 277990, output_tokens: 0 }),
    ]),
  );
  fs.writeFileSync(
    path.join(sub, 'agent-a1.jsonl'),
    jsonl([
      user('NESTOR-RUN: proj PATHWAY: slow\nNESTOR-TAG: proj-wp3-n1-abcd\nSESSION: S1'),
      asst('A', T('10:04'), { input_tokens: 10, cache_creation_input_tokens: 20000, output_tokens: 10 }),
      asst('A', T('10:05'), { input_tokens: 10, cache_creation_input_tokens: 20000, output_tokens: 1000 }),
      asst('B', T('10:40'), { input_tokens: 10, cache_read_input_tokens: 20000, cache_creation_input_tokens: 5000, output_tokens: 2000 }),
    ]),
  );
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'nestor:nestor', finished: true }));
  // A mirror-style worker: no meta, tag lines only, Sonnet.
  fs.writeFileSync(
    path.join(sub, 'agent-w1.jsonl'),
    jsonl([user('NESTOR-RUN: proj PATHWAY: slow'), asst('W', T('10:10'), { input_tokens: 53490 }, 'claude-sonnet-5-5')]),
  );
  fs.writeFileSync(
    path.join(sub, 'agent-g1.jsonl'),
    jsonl([user('GRUNT-TAG: controller-grunt1-ab12'), asst('G', null, { input_tokens: 5000 }, 'claude-haiku-5-5')]),
  );
  fs.mkdirSync(path.join(base, 'ctx-meter'));
  fs.writeFileSync(path.join(base, 'ctx-meter', 'snapshot-S1.json'), JSON.stringify({ updated_at: T('10:30') }));
  if (foreignAt) fs.writeFileSync(path.join(base, 'ctx-meter', 'snapshot-OTHER.json'), JSON.stringify({ updated_at: foreignAt }));
  const row = (at, five, extra = {}) => ({ at, session: 'S1', event: 'tick', verdict: 'GO', five_hour: five, resets_at: RESET, fresh: true, age_s: 0, ...extra });
  const log = path.join(base, 'usage-log.jsonl');
  fs.writeFileSync(
    log,
    jsonl([
      row(T('10:00'), 10, { event: 'spawn:nestor:nestor' }),
      row(T('10:15'), 12),
      row(T('10:20'), 30, { fresh: false }), // stale: ignored
      row(T('10:25'), 15, { event: 'report:nestor:nestor' }),
      row(T('10:50'), 18, { age_s: 60 }), // snapshot taken 10:49
      row(T('13:00'), 50, { resets_at: T('17:00') }), // next window: anchor only
    ]),
  );
  return { base, log };
}

function run(base, args) {
  const r = spawnSync(process.execPath, [CAL, ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: base }, encoding: 'utf8' });
  return { code: r.status, json: r.stdout ? JSON.parse(r.stdout) : null };
}

test('weighted: price ratios, 1h/5m split when present, ttl fallback', () => {
  assert.equal(weighted({ input_tokens: 1000, output_tokens: 100 }), 1500);
  assert.equal(weighted({ cache_read_input_tokens: 1000 }), 100);
  assert.equal(weighted({ cache_creation_input_tokens: 1000 }), 1250);
  assert.equal(weighted({ cache_creation_input_tokens: 1000 }, '1h'), 2000);
  assert.equal(
    weighted({ cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 600 } }, '1h'),
    400 * 1.25 + 600 * 2,
  );
});

test('inferType: meta first, then the own tag line', () => {
  assert.equal(inferType({ agentType: 'general-purpose' }, 'NESTOR-TAG: x'), 'general-purpose');
  assert.equal(inferType({ spawnDepth: 1 }, 'NESTOR-RUN: p\nNESTOR-TAG: x'), 'nestor:nestor');
  assert.equal(inferType(null, 'GRUNT-TAG: g'), 'nestor:grunt');
  assert.equal(inferType(null, 'please see NESTOR-TAG: quoted'), 'unknown');
});

test('median and nearest-rank p90', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
  assert.equal(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
  assert.equal(p90([5]), 5);
});

test('intervals: at least 3 points, inside one window, restart when a reading goes down', () => {
  const rows = [
    { at: T('10:00'), five_hour: 10, resets_at: RESET, fresh: true },
    { at: T('10:10'), five_hour: 12, resets_at: RESET, fresh: true },
    { at: T('10:20'), five_hour: 13, resets_at: RESET, fresh: true },
    { at: T('10:30'), five_hour: 2, resets_at: T('15:30'), fresh: true },
    { at: T('10:40'), five_hour: 4, resets_at: T('15:30'), fresh: true },
    { at: T('10:50'), five_hour: 5, resets_at: T('15:30'), fresh: true },
  ];
  const iv = buildIntervals(readingsFrom(rows));
  assert.deepEqual(iv.map((i) => i.dpct), [3, 3]);
  assert.equal(iv[1].from, Date.parse(T('10:30')));
});

test('fitRate: least squares through the origin with RMS residual; drops foreign and empty intervals', () => {
  const ivs = [
    { from: 0, to: 10, dpct: 10 },
    { from: 10, to: 20, dpct: 12 },
    { from: 20, to: 30, dpct: 3 },
    { from: 30, to: 40, dpct: 3 },
  ];
  const msgs = [{ t: 5, w: 1e6 }, { t: 15, w: 1e6 }, { t: 35, w: 5e5 }];
  const f = fitRate(ivs, msgs, [33]);
  assert.equal(f.used, 2);
  assert.deepEqual(f.dropped, { other_session: 1, no_tokens: 1 });
  assert.equal(f.pct_per_mtok, 11);
  assert.equal(f.residual_pct, 1);
});

test('CLI on the fixture reproduces the hand-computed calibration', () => {
  const { base, log } = fixture();
  const out = path.join(base, 'cal.json');
  const r = run(base, ['--log', log, '--transcripts', base, '--out', out]);
  assert.equal(r.code, 0);
  const c = r.json;
  assert.deepEqual(c.sessions, ['S1']);
  assert.equal(c.pct_per_mtok, 10);
  assert.equal(c.residual_pct, 0);
  assert.deepEqual(c.intervals, { used: 2, other_session: 0, no_tokens: 0, min_points: 3 });
  assert.deepEqual(c.burn_pct.sub_orchestrator, { n: 1, median: 0.67, p90: 0.67 });
  assert.deepEqual(c.burn_pct.worker, { n: 1, median: 0.535, p90: 0.535 });
  assert.deepEqual(c.burn_pct.grunt, { n: 1, median: 0.05, p90: 0.05 });
  assert.deepEqual(c.burn_pct.opus, { n: 0, median: null, p90: null });
  assert.deepEqual(c.pct_per_mtok_by_model, { opus: null, sonnet: null, haiku: null });
  assert.deepEqual(c.pct_per_mtok_se, { opus: null, sonnet: null, haiku: null });
  assert.deepEqual(c.model_fit, {
    fitted: [],
    intervals: { opus: 2, sonnet: 1, haiku: 0 },
    min_intervals: 30,
    rest_share: null,
    residual_pct: null,
    gram_det: null,
    collinear: false,
  });
  const so = c.agents.find((g) => g.type === 'nestor:nestor');
  assert.deepEqual(so, {
    type: 'nestor:nestor',
    model: 'claude-opus-5-5',
    agents: 1,
    startup_median: 20010,
    startup_max: 20010,
    cache_share_median: 0,
    growth_median: 5000,
    turns_median: 2,
    weighted_median: 67020,
  });
  assert.equal(c.agents.find((g) => g.type === 'unknown').model, 'claude-sonnet-5-5');
  assert.equal(c.samples, 3);
  assert.equal(c.first_at, T('10:00'));
  assert.equal(c.last_at, T('13:00'));
  assert.ok(c.notes.some((n) => /1 message\(s\) without a timestamp/.test(n)), c.notes.join('; '));
  assert.equal(c.written, out);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).pct_per_mtok, 10);
});

test('a snapshot of another session updated inside an interval drops that interval', () => {
  const { base, log } = fixture({ foreignAt: T('10:30') });
  const c = run(base, ['--log', log, '--transcripts', base, '--no-write']).json;
  assert.deepEqual(c.intervals, { used: 1, other_session: 1, no_tokens: 0, min_points: 3 });
  assert.equal(c.pct_per_mtok, 10);
  assert.equal(c.written, undefined);
});

test('missing transcripts: one note naming --transcripts, exit 0, burn empty', () => {
  const { base, log } = fixture();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'nestor-cal-empty-'));
  const r = run(base, ['--log', log, '--transcripts', empty, '--no-write']);
  assert.equal(r.code, 0);
  assert.equal(r.json.pct_per_mtok, null);
  assert.ok(r.json.notes.some((n) => /no transcripts for session S1 .*--transcripts/.test(n)));
  assert.equal(r.json.burn_pct.worker.n, 0);
});

test('default write goes to <config>/nestor/calibration.json; bad args and a missing log exit 2', () => {
  const { base, log } = fixture();
  const r = run(base, ['--log', log, '--transcripts', base]);
  assert.equal(r.json.written, path.join(base, 'nestor', 'calibration.json'));
  assert.ok(fs.existsSync(r.json.written));
  assert.equal(run(base, []).code, 2);
  assert.equal(run(base, ['--log', path.join(base, 'nope.jsonl')]).json.error, 'log_not_found');
  assert.equal(run(base, ['--log', log, '--session-id', '../x']).code, 2);
});

// Synthetic intervals [10i, 10i+10] with one Opus and one Sonnet message each; dpct from known coefficients.
function synth(n, { kOpus = 12, kSonnet = 6, kRest = 7, opusMtok, sonnetMtok, noise = () => 0, extra = () => [] }) {
  const ivs = [];
  const msgs = [];
  for (let i = 0; i < n; i++) {
    const o = opusMtok(i), so = sonnetMtok(i);
    msgs.push({ t: 10 * i + 3, w: o * 1e6, fam: 'opus' }, { t: 10 * i + 6, w: so * 1e6, fam: 'sonnet' });
    const more = extra(i);
    msgs.push(...more.map((m) => ({ ...m, t: 10 * i + 8 })));
    const rest = more.reduce((s, m) => s + m.w / 1e6, 0);
    ivs.push({ from: 10 * i, to: 10 * i + 10, dpct: kOpus * o + kSonnet * so + kRest * rest + noise(i) });
  }
  return { ivs, msgs };
}

test('familyOf: opus, sonnet, haiku from the model id, else null', () => {
  assert.equal(familyOf('claude-opus-5-5'), 'opus');
  assert.equal(familyOf('claude-sonnet-5-5'), 'sonnet');
  assert.equal(familyOf('claude-haiku-5-5'), 'haiku');
  assert.equal(familyOf('<synthetic>'), null);
  assert.equal(familyOf(null), null);
});

test('fitRateByModel recovers known per-family coefficients, with standard errors', () => {
  // Opus and Sonnet volumes vary independently; noise ±0.5 points.
  const { ivs, msgs } = synth(40, {
    opusMtok: (i) => 0.1 + ((i * 7) % 11) / 20,
    sonnetMtok: (i) => 0.2 + ((i * 5) % 13) / 15,
    noise: (i) => (i % 2 ? 0.5 : -0.5),
  });
  const f = fitRateByModel(ivs, msgs, []);
  assert.deepEqual(f.fitted, ['opus', 'sonnet']);
  assert.equal(f.collinear, false);
  assert.ok(Math.abs(f.k.opus - 12) < 1, `opus ${f.k.opus}`);
  assert.ok(Math.abs(f.k.sonnet - 6) < 1, `sonnet ${f.k.sonnet}`);
  assert.ok(f.se.opus > 0 && f.se.opus < 1, `se opus ${f.se.opus}`);
  assert.ok(f.se.sonnet > 0 && f.se.sonnet < 1, `se sonnet ${f.se.sonnet}`);
  assert.equal(f.k.haiku, null);
  assert.equal(f.se.haiku, null);
  assert.deepEqual(f.intervals, { opus: 40, sonnet: 40, haiku: 0 });
  // Without noise: exact, zero error.
  const exact = synth(35, { opusMtok: (i) => 0.1 + (i % 4) / 10, sonnetMtok: (i) => 0.3 + (i % 7) / 10 });
  const e = fitRateByModel(exact.ivs, exact.msgs, []);
  assert.equal(e.k.opus, 12);
  assert.equal(e.k.sonnet, 6);
  assert.equal(e.se.opus, 0);
  assert.equal(e.residual_pct, 0);
});

test('fitRateByModel: a family below the minimum gets a free rest coefficient and does not bias the others', () => {
  // Opus in 40 intervals at 10; Sonnet in 20 only at 2 (not fitted). Pricing the rest at a blended rate would pull
  // Opus far off; the free rest column keeps it exact.
  const { ivs, msgs } = synth(40, {
    kOpus: 10,
    kSonnet: 2,
    opusMtok: (i) => 0.1 + (i % 4) / 10,
    sonnetMtok: (i) => (i % 2 ? 0.3 + (i % 7) / 10 : 0),
  });
  const f = fitRateByModel(ivs, msgs, []);
  assert.deepEqual(f.fitted, ['opus']);
  assert.equal(f.intervals.sonnet, 20);
  assert.equal(f.k.opus, 10);
  assert.equal(f.k.sonnet, null);
  assert.ok(f.rest_share > 0.3, `rest_share ${f.rest_share}`);
  // A third family in few intervals at a rate unlike the others: Opus and Sonnet stay exact.
  const h = synth(35, {
    kRest: 30,
    opusMtok: (i) => 0.1 + (i % 4) / 10,
    sonnetMtok: (i) => 0.3 + (i % 7) / 10,
    extra: (i) => (i < 5 ? [{ w: 0.2e6, fam: 'haiku' }] : []),
  });
  const g = fitRateByModel(h.ivs, h.msgs, []);
  assert.deepEqual(g.fitted, ['opus', 'sonnet']);
  assert.equal(g.k.opus, 12);
  assert.equal(g.k.sonnet, 6);
  assert.equal(g.k.haiku, null);
});

test('fitRateByModel: a coefficient at or below zero is left null with a note', () => {
  const { ivs, msgs } = synth(35, { kSonnet: -1, opusMtok: (i) => 0.1 + (i % 4) / 10, sonnetMtok: (i) => 0.3 + (i % 7) / 10 });
  const f = fitRateByModel(ivs, msgs, []);
  assert.deepEqual(f.fitted, ['opus']);
  assert.equal(f.k.opus, 12);
  assert.equal(f.k.sonnet, null);
  assert.equal(f.se.sonnet, null);
  assert.match(f.note, /not plausible .*sonnet -1/);
  // burn never uses a non-positive coefficient
  const st = [{ type: 'general-purpose', model: 'claude-sonnet-5-5', weighted: 1e6, finished: true }];
  assert.equal(burnStats(st, 8, { sonnet: -1.2 }).worker.median, 8);
});

test('fitRateByModel: the collinear flag follows the 0.02 Gram determinant on both sides', () => {
  const mk = (eps) =>
    synth(40, { opusMtok: (i) => 0.1 * (1 + (i % 5)), sonnetMtok: (i) => 0.3 * (1 + (i % 5)) + eps * ((i * 7) % 3) });
  const near = fitRateByModel(...Object.values(mk(0.02)), []);
  const far = fitRateByModel(...Object.values(mk(0.3)), []);
  assert.ok(near.gram_det < 0.02 && near.collinear, `near ${near.gram_det}`);
  assert.ok(far.gram_det >= 0.02 && !far.collinear, `far ${far.gram_det}`);
  assert.equal(far.k.opus, 12);
});

test('fitRateByModel: the same Opus share in every interval is collinear: note, no fit', () => {
  const { ivs, msgs } = synth(40, { opusMtok: (i) => 0.1 * (1 + (i % 5)), sonnetMtok: (i) => 0.3 * (1 + (i % 5)) });
  const f = fitRateByModel(ivs, msgs, []);
  assert.equal(f.collinear, true);
  assert.deepEqual(f.fitted, []);
  assert.deepEqual(f.k, { opus: null, sonnet: null, haiku: null });
  assert.match(f.note, /opus and sonnet .*collinear/);
  assert.ok(f.gram_det < 0.02);
});

test('fitRateByModel: too few intervals gives null for every family', () => {
  const { ivs, msgs } = synth(29, { opusMtok: (i) => 0.1 + (i % 4) / 10, sonnetMtok: (i) => 0.3 + (i % 7) / 10 });
  const f = fitRateByModel(ivs, msgs, []);
  assert.deepEqual(f.fitted, []);
  assert.deepEqual(f.k, { opus: null, sonnet: null, haiku: null });
  assert.deepEqual(f.intervals, { opus: 29, sonnet: 29, haiku: 0 });
  assert.equal(f.note, null);
  // With a lower minimum the same data fits.
  assert.equal(fitRateByModel(ivs, msgs, [], { minIntervals: 20 }).k.opus, 12);
});

test('burnStats: an agent uses its family coefficient when fitted, else the blended one', () => {
  const stats = [
    { type: 'nestor:nestor', model: 'claude-opus-5-5', weighted: 1e6, finished: true },
    { type: 'general-purpose', model: 'claude-sonnet-5-5', weighted: 1e6, finished: true },
    { type: 'nestor:grunt', model: 'claude-haiku-5-5', weighted: 1e6, finished: true },
  ];
  const b = burnStats(stats, 8, { opus: 12, sonnet: 6, haiku: null });
  assert.equal(b.sub_orchestrator.median, 12);
  assert.equal(b.worker.median, 6);
  assert.equal(b.grunt.median, 8);
  assert.equal(burnStats(stats, 8).worker.median, 8);
});

test('calibrate: per-model coefficients from agents and log rows, and burn at the own family rate', () => {
  // 32 intervals of 10 min; Opus a/4 Mtok and Sonnet b/2 Mtok each, so dpct = 3a + 3b (whole points).
  const t0 = Date.parse(T('06:00'));
  const at = (i) => new Date(t0 + i * 600_000).toISOString();
  const rows = [];
  const opus = [], sonnet = [];
  let pct = 0;
  rows.push({ at: at(0), session: 'S', five_hour: 0, resets_at: T('23:00'), fresh: true, age_s: 0 });
  for (let i = 0; i < 32; i++) {
    const a = 1 + (i % 3), b = 1 + ((i * 2) % 5);
    const t = t0 + i * 600_000 + 300_000;
    opus.push({ t, model: 'claude-opus-5-5', usage: { input_tokens: (a / 4) * 1e6 } });
    sonnet.push({ t, model: 'claude-sonnet-5-5', usage: { input_tokens: (b / 2) * 1e6 } });
    pct += 3 * a + 3 * b;
    rows.push({ at: at(i + 1), session: 'S', five_hour: pct, resets_at: T('23:00'), fresh: true, age_s: 0 });
  }
  const agents = [
    { type: 'nestor:nestor', finished: true, messages: opus },
    { type: 'general-purpose', finished: true, messages: sonnet },
  ];
  const c = calibrate({ rows, agents, sessions: ['S'] });
  assert.equal(c.intervals.used, 32);
  assert.deepEqual(c.pct_per_mtok_by_model, { opus: 12, sonnet: 6, haiku: null });
  assert.deepEqual(c.model_fit.fitted, ['opus', 'sonnet']);
  assert.equal(c.model_fit.rest_share, 0);
  const wo = opus.reduce((s, m) => s + m.usage.input_tokens, 0) / 1e6;
  const ws = sonnet.reduce((s, m) => s + m.usage.input_tokens, 0) / 1e6;
  assert.equal(c.burn_pct.sub_orchestrator.median, Math.round(wo * 12 * 1000) / 1000);
  assert.equal(c.burn_pct.worker.median, Math.round(ws * 6 * 1000) / 1000);
});

// Read-weight fit: interval i holds `read(i)` Mtok of cache reads and `rest(i)` Mtok of input in one message;
// dpct = kRest · (rest + wRead · read) + noise.
function synthRead(n, { read, rest, kRest = 10, wRead = 0.02, noise = () => 0 }) {
  const ivs = [], msgs = [];
  for (let i = 0; i < n; i++) {
    const from = i * 100, to = from + 100;
    const r = read(i), q = rest(i);
    ivs.push({ from, to, dpct: kRest * (q + wRead * r) + noise(i) });
    msgs.push({ t: from + 50, read: r * 1e6, rest: q * 1e6, w: (q + 0.1 * r) * 1e6, fam: 'opus' });
  }
  return { ivs, msgs };
}

test('weightedParts: reads raw, the rest at price weights; together they give weighted()', () => {
  const u = { input_tokens: 10, cache_read_input_tokens: 20000, cache_creation_input_tokens: 5000, output_tokens: 2000 };
  const p = weightedParts(u, '1h');
  assert.deepEqual(p, { read: 20000, rest: 10 + 10000 + 10000 });
  assert.equal(p.rest + 0.1 * p.read, weighted(u, '1h'));
});

test('fitReadWeight recovers a known read weight within its error', () => {
  const { ivs, msgs } = synthRead(40, {
    read: (i) => 2 + ((i * 7) % 11),
    rest: (i) => 0.2 + ((i * 5) % 13) / 10,
    noise: (i) => (i % 2 ? 0.5 : -0.5),
  });
  const f = fitReadWeight(ivs, msgs, []);
  assert.equal(f.accepted, true, f.note);
  assert.ok(Math.abs(f.w_read - 0.02) <= 2 * f.se, `w ${f.w_read} ± ${f.se}`);
  assert.ok(f.se > 0 && f.se < 0.01, `se ${f.se}`);
  assert.ok(Math.abs(f.k_rest - 10) < 1, `k_rest ${f.k_rest}`);
  assert.equal(f.intervals, 40);
  // Without noise: exact.
  const e = synthRead(35, { read: (i) => 1 + (i % 4), rest: (i) => 0.3 + (i % 7) / 10 });
  const g = fitReadWeight(e.ivs, e.msgs, []);
  assert.equal(g.w_read, 0.02);
  assert.equal(g.se, 0);
  assert.equal(g.k_rest, 10);
});

test('fitReadWeight: reads in step with the rest are collinear: note, not accepted', () => {
  const { ivs, msgs } = synthRead(40, { read: (i) => 3 * (1 + (i % 5)), rest: (i) => 0.5 * (1 + (i % 5)) });
  const f = fitReadWeight(ivs, msgs, []);
  assert.equal(f.accepted, false);
  assert.equal(f.w_read, null);
  assert.ok(f.gram_det < 0.02);
  assert.match(f.note, /price weight 0.1 kept: .*collinear/);
});

test('fitReadWeight: a negative or too uncertain read coefficient is not accepted', () => {
  const neg = synthRead(40, { wRead: -0.05, read: (i) => 1 + (i % 4), rest: (i) => 0.3 + (i % 7) / 10 });
  const f = fitReadWeight(neg.ivs, neg.msgs, []);
  assert.equal(f.accepted, false);
  assert.ok(f.k_read < 0);
  assert.match(f.note, /not plausible .*read -0\.5/);
  // Large noise against a small read share: the error exceeds half the value.
  const loose = synthRead(40, {
    wRead: 0.01,
    read: (i) => 1 + (i % 4),
    rest: (i) => 0.3 + (i % 7) / 10,
    noise: (i) => (i % 3 ? 1.5 : -3),
  });
  const g = fitReadWeight(loose.ivs, loose.msgs, []);
  assert.equal(g.accepted, false);
  assert.ok(g.se >= 0.5 * g.w_read, `w ${g.w_read} ± ${g.se}`);
  assert.match(g.note, /error .* is not below 50 % of/);
  // No cache reads at all.
  const none = synthRead(35, { read: () => 0, rest: (i) => 0.3 + (i % 7) / 10 });
  assert.match(fitReadWeight(none.ivs, none.msgs, []).note, /no cache reads/);
});

// calibrate input: 36 intervals of 10 min, one Opus message each with `read(i)` cache reads and `inp(i)` input.
function readRows({ read, inp, kRest = 10, wRead = 0.02 }) {
  const t0 = Date.parse(T('06:00'));
  const at = (i) => new Date(t0 + i * 600_000).toISOString();
  const rows = [{ at: at(0), session: 'S', five_hour: 0, resets_at: T('23:00'), fresh: true, age_s: 0 }];
  const msgs = [];
  let pct = 0;
  for (let i = 0; i < 36; i++) {
    const r = read(i), q = inp(i);
    msgs.push({ t: t0 + i * 600_000 + 300_000, model: 'claude-opus-5-5', usage: { input_tokens: q * 1e6, cache_read_input_tokens: r * 1e6 } });
    pct += kRest * (q + wRead * r);
    rows.push({ at: at(i + 1), session: 'S', five_hour: pct, resets_at: T('23:00'), fresh: true, age_s: 0 });
  }
  return { rows, agents: [{ type: 'nestor:nestor', finished: true, messages: msgs }] };
}

test('calibrate: an accepted read weight is used for pct_per_mtok, the per-model fit, agents and burn', () => {
  const { rows, agents } = readRows({ read: (i) => 5 * (1 + (i % 4)), inp: (i) => 0.3 + (i % 7) / 10 });
  const c = calibrate({ rows, agents, sessions: ['S'] });
  assert.equal(c.weights.fitted, true);
  assert.equal(c.weights.cache_read, 0.02);
  assert.equal(c.weights.cache_read_se, 0);
  assert.equal(c.weights.cache_read_price, 0.1);
  assert.equal(c.read_weight_fit.accepted, true);
  // At the fitted weight the one-column fit gives k_rest exactly.
  assert.equal(c.pct_per_mtok, 10);
  assert.equal(c.residual_pct, 0);
  const w = agents[0].messages.reduce((s, m) => s + m.usage.input_tokens + 0.02 * m.usage.cache_read_input_tokens, 0);
  assert.equal(c.agents[0].weighted_median, Math.round(w));
  assert.equal(c.burn_pct.sub_orchestrator.median, Math.round((w / 1e6) * 10 * 1000) / 1000);
});

test('calibrate: --price-weights (priceWeights) gives the S3 output; a rejected fit keeps 0.1 with a note', () => {
  const { rows, agents } = readRows({ read: (i) => 5 * (1 + (i % 4)), inp: (i) => 0.3 + (i % 7) / 10 });
  const p = calibrate({ rows, agents, sessions: ['S'], now: 0, priceWeights: true });
  assert.deepEqual(p.weights, { input: 1, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2, output: 5, fitted: false });
  assert.equal(p.read_weight_fit, undefined);
  const w = agents[0].messages.reduce((s, m) => s + m.usage.input_tokens + 0.1 * m.usage.cache_read_input_tokens, 0);
  assert.equal(p.agents[0].weighted_median, Math.round(w));
  assert.notEqual(p.pct_per_mtok, 10);
  // Reads in step with the input: the fit is rejected and the output equals the price-weight run apart from the note.
  const col = readRows({ read: (i) => 5 * (1 + (i % 4)), inp: (i) => 0.5 * (1 + (i % 4)) });
  const a = calibrate({ rows: col.rows, agents: col.agents, sessions: ['S'], now: 0 });
  const b = calibrate({ rows: col.rows, agents: col.agents, sessions: ['S'], now: 0, priceWeights: true });
  assert.equal(a.weights.fitted, false);
  assert.match(a.notes.join('; '), /read weight not fitted, price weight 0.1 kept: .*collinear/);
  const strip = (x) => ({ ...x, read_weight_fit: undefined, notes: x.notes.filter((n) => !/read weight/.test(n)) });
  assert.deepEqual(strip(a), strip(b));
});

test('CLI: --price-weights is accepted and skips the read-weight fit', () => {
  const { base, log } = fixture();
  const r = run(base, ['--log', log, '--transcripts', base, '--no-write', '--price-weights']);
  assert.equal(r.code, 0);
  assert.equal(r.json.read_weight_fit, undefined);
  assert.equal(r.json.weights.fitted, false);
  assert.equal(r.json.pct_per_mtok, 10);
  const d = run(base, ['--log', log, '--transcripts', base, '--no-write']);
  assert.equal(d.json.read_weight_fit.accepted, false);
  assert.equal(d.json.pct_per_mtok, 10);
});

test('fitReadWeight: the error matches a hand-computed delta method on correlated columns', () => {
  // Independent 2x2 solution: k = (XᵀX)⁻¹ Xᵀy, cov = σ² (XᵀX)⁻¹, var(w) = w² (vr/kr² + vs/ks² − 2c/(kr·ks)).
  const { ivs, msgs } = synthRead(12, {
    read: (i) => 4 + i + (i % 3),
    rest: (i) => 0.5 + 0.1 * i + 0.4 * ((i * 5) % 3),
    noise: (i) => [0.4, -0.3, 0.1, -0.5, 0.2, 0.3, -0.2, -0.4, 0.5, 0.1, -0.1, -0.2][i],
  });
  const X = msgs.map((m) => [m.read / 1e6, m.rest / 1e6]);
  const y = ivs.map((v) => v.dpct);
  const s = (f) => X.reduce((t, r, i) => t + f(r, i), 0);
  const a = s((r) => r[0] * r[0]), b = s((r) => r[0] * r[1]), d = s((r) => r[1] * r[1]);
  const det = a * d - b * b;
  const inv = [[d / det, -b / det], [-b / det, a / det]];
  const xy = [s((r, i) => r[0] * y[i]), s((r, i) => r[1] * y[i])];
  const kr = inv[0][0] * xy[0] + inv[0][1] * xy[1], ks = inv[1][0] * xy[0] + inv[1][1] * xy[1];
  const sig2 = s((r, i) => (y[i] - kr * r[0] - ks * r[1]) ** 2) / (X.length - 2);
  const [vr, c, vs] = [sig2 * inv[0][0], sig2 * inv[0][1], sig2 * inv[1][1]];
  const w = kr / ks;
  const se = w * Math.sqrt(vr / kr ** 2 + vs / ks ** 2 - (2 * c) / (kr * ks));
  const seWrongSign = w * Math.sqrt(vr / kr ** 2 + vs / ks ** 2 + (2 * c) / (kr * ks));
  assert.ok(Math.abs(se - seWrongSign) > 1e-3, 'design must make the covariance term matter');
  const f = fitReadWeight(ivs, msgs, [], { maxRelSe: 10 });
  assert.equal(f.w_read, Math.round(w * 1e4) / 1e4);
  assert.equal(f.se, Math.round(se * 1e4) / 1e4);
});

test('fitReadWeight: reads without any other tokens get their own note; no interval adds no read note', () => {
  const only = synthRead(35, { read: (i) => 1 + (i % 4), rest: () => 0 });
  assert.match(fitReadWeight(only.ivs, only.msgs, []).note, /no tokens besides cache reads/);
  const c = calibrate({ rows: [], agents: [], sessions: ['S'] });
  assert.ok(!c.notes.some((n) => /read weight/.test(n)), c.notes.join('; '));
});
