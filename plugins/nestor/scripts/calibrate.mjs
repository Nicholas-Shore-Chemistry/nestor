// calibrate.mjs: what a NestOr run cost, measured. Reads the run's usage log (gate and tick readings) and the
// transcripts of the run's sessions, and prints one JSON object. Facts only; no threshold changes (phase B uses it).
//
//   node calibrate.mjs --log orchestration/usage-log.jsonl [--session-id <id>] [--transcripts <config dir>]
//                      [--price-weights] [--out <file> | --no-write]
//
// Sessions: --session-id, else every `session` found in the log. Transcripts are read from
// <transcripts>/projects/*/<session>.jsonl and <session>/subagents/agent-*.jsonl (default: the Claude config dir).
// In a sandbox without access to ~/.claude/projects, pass the ctx-mirror folder as --transcripts.
//
// Output:
// - agents: per agent type and model: start-up tokens (median, max), share of start-up served from cache,
//   growth per turn, turns, weighted token-equivalents (weights below).
// - pct_per_mtok: 5h percent per million weighted token-equivalents, least squares through the origin over
//   intervals between log readings inside one 5h window. Readings are whole percents, so an interval spans at
//   least MIN_POINTS points. Intervals are dropped when another session's snapshot was updated inside them
//   (another session spent usage) or when the run's sessions spent nothing in them. residual_pct is the RMS error.
// - pct_per_mtok_by_model: the same fit with one coefficient per model family (opus, sonnet, haiku) that has tokens
//   in at least MIN_MODEL_INTERVALS used intervals; other families' tokens share one free rest coefficient. null where
//   not fitted, not plausible (≤ 0), or for all when the shares are nearly the same in every interval (collinear).
//   pct_per_mtok_se: their standard errors. model_fit: intervals per family, residual, collinearity.
// - weights: the cache-read weight is fitted from the data (two columns: cache-read Mtok and the rest at price
//   weights; w = k_read / k_rest, error by the delta method) and used for every figure above when the fit is
//   accepted (not collinear, both coefficients > 0, error below MAX_READ_WEIGHT_REL_SE of the value). Otherwise
//   the price weight 0.1 stays, with a note. read_weight_fit: the fit's numbers. --price-weights skips the fit.
// - burn_pct: percent of the 5h window per finished sub-orchestrator, worker, Opus agent and grunt (median, p90),
//   each agent at its own family's coefficient when fitted, else at the blended one.
// - samples, first_at, last_at, notes.
// Writes the same JSON to <config>/nestor/calibration.json unless --no-write or --out; a denied write is a note.
// Exit 0 with a result (even an empty one), 2 on bad arguments or an unreadable log.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveConfigDir, snapshotDir } from './lib/config-dir.mjs';

/** Weights relative to one uncached input token (API price ratios). */
export const WEIGHTS = { input: 1, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2, output: 5 };
export const MIN_POINTS = 3;
/** A family gets its own coefficient only with tokens in at least this many used intervals. */
export const MIN_MODEL_INTERVALS = 30;
export const FAMILIES = ['opus', 'sonnet', 'haiku'];
/**
 * Below this determinant of the column-normalised Gram matrix the families are treated as collinear (for two
 * families: cosine between their token columns above about 0.99).
 */
export const COLLINEAR_DET = 0.02;
/** The fitted cache-read weight is used only when its standard error is below this share of its value. */
export const MAX_READ_WEIGHT_REL_SE = 0.5;
const WINDOW_SLACK_MS = 5 * 60_000;
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

/** Context size of one request: everything it read as input. */
export const ctxOf = (u) => num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);

/**
 * Weighted token-equivalents of one message. The cache write uses the 5m/1h split when the usage carries it,
 * else `ttl` ('1h' for NestOr's own agent types, which run with a 1 h cache; '5m' otherwise).
 */
export function weighted(u, ttl = '5m', w = WEIGHTS) {
  const cw = num(u.cache_creation_input_tokens);
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
  let write;
  if (cc && (Number.isFinite(cc.ephemeral_5m_input_tokens) || Number.isFinite(cc.ephemeral_1h_input_tokens))) {
    const w5 = num(cc.ephemeral_5m_input_tokens), w1 = num(cc.ephemeral_1h_input_tokens);
    const rest = Math.max(0, cw - w5 - w1);
    write = w5 * w.cache_write_5m + w1 * w.cache_write_1h + rest * (ttl === '1h' ? w.cache_write_1h : w.cache_write_5m);
  } else write = cw * (ttl === '1h' ? w.cache_write_1h : w.cache_write_5m);
  return num(u.input_tokens) * w.input + num(u.cache_read_input_tokens) * w.cache_read + write + num(u.output_tokens) * w.output;
}

/** One message split for the read-weight fit: raw cache-read tokens, and everything else at price weights. */
export const weightedParts = (u, ttl = '5m') => ({
  read: num(u.cache_read_input_tokens),
  rest: weighted(u, ttl, { ...WEIGHTS, cache_read: 0 }),
});

function readJsonl(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* skip malformed lines */
    }
  }
  return out;
}

/**
 * One transcript's API messages in first-seen order, de-duplicated by message id (one message can span several
 * lines; the last line's usage and timestamp stand for it), plus the first user message's text.
 */
export function readTranscript(file) {
  const byId = new Map();
  let anon = 0;
  let firstUser = null;
  for (const e of readJsonl(file)) {
    if (e?.type === 'user' && firstUser === null) {
      const c = e?.message?.content;
      firstUser = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n') : '';
    }
    if (e?.type !== 'assistant') continue;
    const u = e?.message?.usage ?? e?.usage;
    if (!u || typeof u !== 'object') continue;
    const id = typeof e?.message?.id === 'string' ? e.message.id : `anon-${anon++}`;
    const prev = byId.get(id);
    const t = Date.parse(e?.timestamp ?? '');
    const m = e?.message?.model;
    byId.set(id, {
      usage: u,
      t: Number.isFinite(t) ? t : (prev?.t ?? null),
      model: typeof m === 'string' && m !== '<synthetic>' ? m : (prev?.model ?? null),
    });
  }
  return { messages: [...byId.values()], firstUser: firstUser ?? '' };
}

/** Agent type: meta.json's agentType, else from the first message's own tag line (the ctx-mirror keeps only those). */
export function inferType(meta, firstUser) {
  if (typeof meta?.agentType === 'string' && meta.agentType) return meta.agentType;
  const tag = /^(NESTOR-TAG|GRUNT-TAG|ORCH-TAG):/m.exec(firstUser ?? '')?.[1];
  if (tag === 'NESTOR-TAG') return 'nestor:nestor';
  if (tag === 'GRUNT-TAG') return 'nestor:grunt';
  return 'unknown';
}

function findSession(configDir, sessionId) {
  let dirs;
  try {
    dirs = fs.readdirSync(path.join(configDir, 'projects'), { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return null;
  }
  for (const d of dirs) {
    const main = path.join(configDir, 'projects', d.name, `${sessionId}.jsonl`);
    const subDir = path.join(configDir, 'projects', d.name, sessionId, 'subagents');
    if (fs.existsSync(main) || fs.existsSync(subDir)) return { main, subDir };
  }
  return null;
}

/** Every agent of one session: the main transcript as `controller`, then each sub-agent. null if not found. */
export function loadSession(configDir, sessionId) {
  if (!SAFE_ID.test(sessionId)) return null;
  const found = findSession(configDir, sessionId);
  if (!found) return null;
  const agents = [];
  if (fs.existsSync(found.main)) {
    const tr = readTranscript(found.main);
    agents.push({ id: null, session: sessionId, type: 'controller', finished: true, ...tr });
  }
  let files = [];
  try {
    files = fs.readdirSync(found.subDir).filter((f) => /^agent-[A-Za-z0-9._-]+\.jsonl$/.test(f)).sort();
  } catch {
    /* no sub-agents */
  }
  for (const f of files) {
    const id = f.slice('agent-'.length, -'.jsonl'.length);
    let meta = null;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(found.subDir, `agent-${id}.meta.json`), 'utf8'));
    } catch {
      /* no meta (or the mirror's spawnDepth-only meta) */
    }
    const tr = readTranscript(path.join(found.subDir, f));
    agents.push({ id, session: sessionId, type: inferType(meta, tr.firstUser), finished: meta?.finished !== false, ...tr });
  }
  return agents;
}

/** Model family from a model id: 'opus', 'sonnet', 'haiku', else null. */
export const familyOf = (model) => FAMILIES.find((f) => new RegExp(f, 'i').test(model ?? '')) ?? null;

const ttlOf = (type) => (typeof type === 'string' && type.startsWith('nestor:') ? '1h' : '5m');

/** Per-agent facts: start-up, cache share, growth per turn, turns, weighted total, model. null without messages. */
export function agentStats(a, w = WEIGHTS) {
  const ms = a.messages;
  if (!ms.length) return null;
  const ttl = ttlOf(a.type);
  const first = ctxOf(ms[0].usage);
  const last = ctxOf(ms[ms.length - 1].usage);
  const model = [...ms].reverse().find((m) => m.model)?.model ?? null;
  return {
    type: a.type,
    model,
    startup: first,
    cache_share: first > 0 ? num(ms[0].usage.cache_read_input_tokens) / first : null,
    growth: ms.length > 1 ? (last - first) / (ms.length - 1) : null,
    turns: ms.length,
    weighted: ms.reduce((s, m) => s + weighted(m.usage, ttl, w), 0),
    finished: a.finished,
  };
}

export function median(xs) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
/** Nearest-rank p90. */
export function p90(xs) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.ceil(0.9 * s.length) - 1] : null;
}
const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const r0 = (x) => (Number.isFinite(x) ? Math.round(x) : null);

export function groupStats(stats) {
  const groups = new Map();
  for (const s of stats) {
    const k = `${s.type}|${s.model ?? '?'}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  return [...groups.values()].map((g) => ({
    type: g[0].type,
    model: g[0].model,
    agents: g.length,
    startup_median: r0(median(g.map((s) => s.startup))),
    startup_max: Math.max(...g.map((s) => s.startup)),
    cache_share_median: r3(median(g.map((s) => s.cache_share))),
    growth_median: r0(median(g.map((s) => s.growth))),
    turns_median: r1(median(g.map((s) => s.turns))),
    weighted_median: r0(median(g.map((s) => s.weighted))),
  }));
}

/** Gate readings from log rows: fresh 5h readings with a window, timed at the snapshot (at - age_s). */
export function readingsFrom(rows, sessions = null) {
  const out = [];
  for (const r of rows) {
    if (sessions && r.session !== undefined && !sessions.includes(r.session)) continue;
    if (r.fresh !== true || typeof r.five_hour !== 'number' || !Number.isFinite(r.five_hour)) continue;
    const at = Date.parse(r.at ?? ''), reset = Date.parse(r.resets_at ?? '');
    if (!Number.isFinite(at) || !Number.isFinite(reset)) continue;
    out.push({ t: at - num(r.age_s) * 1000, pct: r.five_hour, reset });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Intervals of at least MIN_POINTS inside one window: greedy from each anchor to the first reading MIN_POINTS above it. */
export function buildIntervals(readings) {
  const out = [];
  let anchor = null;
  for (const r of readings) {
    if (!anchor || Math.abs(r.reset - anchor.reset) > WINDOW_SLACK_MS || r.pct < anchor.pct) {
      anchor = r; // new window (or a reading that went down: start over)
      continue;
    }
    if (r.pct - anchor.pct >= MIN_POINTS) {
      out.push({ from: anchor.t, to: r.t, dpct: r.pct - anchor.pct });
      anchor = r;
    }
  }
  return out;
}

/** updated_at of every snapshot file not written by one of `sessions` (snapshot-<session>.json). */
export function foreignSnapshotTimes(dir, sessions) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^snapshot-.+\.json$/.test(f));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    if (sessions.includes(f.slice('snapshot-'.length, -'.json'.length))) continue;
    try {
      const t = Date.parse(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))?.updated_at ?? '');
      if (Number.isFinite(t)) out.push(t);
    } catch {
      /* skip unreadable */
    }
  }
  return out;
}

/** Intervals the fit can use, each with the weighted tokens per family (`fam` on a message; null = unknown). */
function selectIntervals(intervals, messages, foreignTimes) {
  const used = [];
  const dropped = { other_session: 0, no_tokens: 0 };
  for (const iv of intervals) {
    if (foreignTimes.some((t) => t > iv.from && t <= iv.to)) {
      dropped.other_session++;
      continue;
    }
    const by = {};
    let w = 0, read = 0, rest = 0;
    for (const m of messages) {
      if (!(m.t > iv.from && m.t <= iv.to)) continue;
      w += m.w;
      read += num(m.read);
      rest += num(m.rest);
      const f = m.fam ?? 'other';
      by[f] = (by[f] ?? 0) + m.w / 1e6;
    }
    if (w <= 0) {
      dropped.no_tokens++;
      continue;
    }
    used.push({ x: w / 1e6, y: iv.dpct, by, read: read / 1e6, rest: rest / 1e6 });
  }
  return { used, dropped };
}

/**
 * Least squares through the origin: dpct ≈ k · mtok. `messages` are { t, w } (weighted tokens at time t).
 * Returns { pct_per_mtok, residual_pct, used, dropped }.
 */
export function fitRate(intervals, messages, foreignTimes = []) {
  const { used, dropped } = selectIntervals(intervals, messages, foreignTimes);
  if (!used.length) return { pct_per_mtok: null, residual_pct: null, used: 0, dropped };
  const k = used.reduce((s, p) => s + p.x * p.y, 0) / used.reduce((s, p) => s + p.x * p.x, 0);
  const rms = Math.sqrt(used.reduce((s, p) => s + (p.y - k * p.x) ** 2, 0) / used.length);
  return { pct_per_mtok: r3(k), residual_pct: r3(rms), used: used.length, dropped };
}

/** Inverse of a small symmetric matrix by Gauss-Jordan; null when singular. */
function invert(a) {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (!(Math.abs(m[p][c]) > 1e-12)) return null;
    [m[c], m[p]] = [m[p], m[c]];
    const d = m[c][c];
    for (let j = 0; j < 2 * n; j++) m[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c];
      for (let j = 0; j < 2 * n; j++) m[r][j] -= f * m[c][j];
    }
  }
  return m.map((row) => row.slice(n));
}

function det(a) {
  const n = a.length;
  const m = a.map((row) => [...row]);
  let d = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (m[p][c] === 0) return 0;
    if (p !== c) {
      [m[c], m[p]] = [m[p], m[c]];
      d = -d;
    }
    d *= m[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let j = c; j < n; j++) m[r][j] -= f * m[c][j];
    }
  }
  return d;
}

/**
 * Least squares through the origin, y ≈ X k, solved on the column-normalised Gram matrix. Returns
 * { gramDet, collinear } when its determinant is below COLLINEAR_DET (more than one column), { gramDet, singular }
 * when the system cannot be solved or n ≤ columns, else { gramDet, k, cov, rss, n }. cov = σ² (XᵀX)⁻¹,
 * σ² = RSS / (n − columns).
 */
function olsOrigin(X, y) {
  const n = X.length, q = X[0]?.length ?? 0;
  const G = Array.from({ length: q }, (_, i) => Array.from({ length: q }, (_, j) => X.reduce((s, row) => s + row[i] * row[j], 0)));
  const d = G.map((row, i) => Math.sqrt(row[i]));
  if (!d.every((v) => v > 0)) return { gramDet: 0, singular: true };
  const norm = G.map((row, i) => row.map((g, j) => g / (d[i] * d[j])));
  const gramDet = det(norm);
  if (q > 1 && !(gramDet >= COLLINEAR_DET)) return { gramDet, collinear: true };
  const invN = invert(norm);
  if (!invN || n <= q) return { gramDet, singular: true };
  const inv = invN.map((row, i) => row.map((v, j) => v / (d[i] * d[j])));
  const Xty = Array.from({ length: q }, (_, i) => X.reduce((s, row, r) => s + row[i] * y[r], 0));
  const k = inv.map((row) => row.reduce((s, v, j) => s + v * Xty[j], 0));
  const rss = X.reduce((s, row, r) => s + (y[r] - row.reduce((t, v, j) => t + v * k[j], 0)) ** 2, 0);
  const sigma2 = rss / (n - q);
  return { gramDet, k, cov: inv.map((row) => row.map((v) => v * sigma2)), rss, n };
}

/**
 * Per-family fit: dpct ≈ Σ k_f · mtok_f + k_rest · mtok_rest, through the origin. A family gets its own k_f when it
 * has tokens in at least `minIntervals` used intervals; the rest (other families, unknown model) gets one free
 * nuisance coefficient, so it cannot bias the fitted families (not reported; its share is `rest_share`).
 * Standard errors from σ² (XᵀX)⁻¹ with σ² = RSS / (n − p). Collinear columns (normalised Gram determinant below
 * COLLINEAR_DET) are reported, not fitted. A coefficient ≤ 0 is not plausible: null, with a note.
 */
export function fitRateByModel(intervals, messages, foreignTimes = [], { minIntervals = MIN_MODEL_INTERVALS } = {}) {
  const { used } = selectIntervals(intervals, messages, foreignTimes);
  const nullFams = () => Object.fromEntries(FAMILIES.map((f) => [f, null]));
  const counts = Object.fromEntries(FAMILIES.map((f) => [f, used.filter((p) => (p.by[f] ?? 0) > 0).length]));
  const fams = FAMILIES.filter((f) => counts[f] >= minIntervals);
  const res = {
    k: nullFams(),
    se: nullFams(),
    intervals: counts,
    fitted: [],
    rest_share: null,
    residual_pct: null,
    gram_det: null,
    collinear: false,
    note: null,
  };
  if (!fams.length) return res;
  const rest = (p) => Object.entries(p.by).reduce((s, [f, x]) => (fams.includes(f) ? s : s + x), 0);
  const total = used.reduce((s, p) => s + p.x, 0);
  const restTotal = used.reduce((s, p) => s + rest(p), 0);
  res.rest_share = r3(total > 0 ? restTotal / total : 0);
  const cols = restTotal > 0 ? [...fams, 'rest'] : fams;
  const X = used.map((p) => cols.map((f) => (f === 'rest' ? rest(p) : (p.by[f] ?? 0))));
  const ols = olsOrigin(X, used.map((p) => p.y));
  res.gram_det = r3(ols.gramDet);
  if (ols.collinear) {
    res.collinear = true;
    res.note = `per-model fit skipped: ${cols.join(' and ')} token shares are nearly the same in every interval (collinear)`;
    return res;
  }
  if (ols.singular) {
    res.note = 'per-model fit skipped: too few intervals or a singular system';
    return res;
  }
  const { k, cov } = ols;
  const bad = [];
  fams.forEach((f, i) => {
    if (!(k[i] > 0)) {
      bad.push(`${f} ${r3(k[i])}`);
      return;
    }
    res.k[f] = r3(k[i]);
    res.se[f] = r3(Math.sqrt(Math.max(0, cov[i][i])));
    res.fitted.push(f);
  });
  if (bad.length) res.note = `per-model coefficient not plausible (≤ 0), left null: ${bad.join(', ')}`;
  res.residual_pct = r3(Math.sqrt(ols.rss / ols.n));
  return res;
}

/**
 * Cache-read weight from the data: dpct ≈ k_read · read Mtok + k_rest · rest Mtok (rest = input, cache write and
 * output at price weights), through the origin. `messages` are { t, w, read, rest }. w_read = k_read / k_rest, its
 * standard error by the delta method from the covariance. `accepted` only when not collinear, both coefficients
 * > 0 and se below `maxRelSe` of w_read; else `note` says why (the caller keeps the price weight).
 */
export function fitReadWeight(intervals, messages, foreignTimes = [], { maxRelSe = MAX_READ_WEIGHT_REL_SE } = {}) {
  const { used } = selectIntervals(intervals, messages, foreignTimes);
  const res = { accepted: false, w_read: null, se: null, k_read: null, k_rest: null, k_read_se: null, k_rest_se: null, intervals: used.length, residual_pct: null, gram_det: null, note: null };
  const keep = (why) => ((res.note = `read weight not fitted, price weight ${WEIGHTS.cache_read} kept: ${why}`), res);
  if (!used.some((p) => p.read > 0)) return keep('no cache reads in the used intervals');
  if (!used.some((p) => p.rest > 0)) return keep('no tokens besides cache reads in the used intervals');
  const ols = olsOrigin(used.map((p) => [p.read, p.rest]), used.map((p) => p.y));
  res.gram_det = r3(ols.gramDet);
  if (ols.collinear) return keep('cache reads and the rest grow in step in every interval (collinear)');
  if (ols.singular) return keep('too few intervals or a singular system');
  const [kr, ks] = ols.k;
  const [[vr, c], [, vs]] = ols.cov;
  res.k_read = r3(kr);
  res.k_rest = r3(ks);
  res.k_read_se = r3(Math.sqrt(Math.max(0, vr)));
  res.k_rest_se = r3(Math.sqrt(Math.max(0, vs)));
  res.residual_pct = r3(Math.sqrt(ols.rss / ols.n));
  if (!(kr > 0) || !(ks > 0)) return keep(`coefficient not plausible (≤ 0): read ${r3(kr)}, rest ${r3(ks)}`);
  const w = kr / ks;
  const se = w * Math.sqrt(Math.max(0, vr / kr ** 2 + vs / ks ** 2 - (2 * c) / (kr * ks)));
  res.w_read = Math.round(w * 1e4) / 1e4;
  res.se = Math.round(se * 1e4) / 1e4;
  if (!(se < maxRelSe * w)) return keep(`error ${res.se} is not below ${maxRelSe * 100} % of ${res.w_read}`);
  res.accepted = true;
  return res;
}

function category(s) {
  if (s.type === 'controller') return null;
  if (s.type === 'nestor:nestor') return 'sub_orchestrator';
  if (s.type === 'nestor:grunt') return 'grunt';
  if (/opus/i.test(s.model ?? '')) return 'opus';
  return 'worker';
}

/** Burn per category; `byModel` (family -> coefficient or null) overrides the blended `k` for its family. */
export function burnStats(stats, k, byModel = {}) {
  const out = {};
  const kOf = (s) => (byModel[familyOf(s.model)] > 0 ? byModel[familyOf(s.model)] : k);
  for (const c of ['sub_orchestrator', 'worker', 'opus', 'grunt']) {
    const xs = Number.isFinite(k) ? stats.filter((s) => s.finished && category(s) === c).map((s) => (s.weighted / 1e6) * kOf(s)) : [];
    out[c] = { n: xs.length, median: r3(median(xs)), p90: r3(p90(xs)) };
  }
  return out;
}

/** The whole calibration from log rows and loaded agents. Pure apart from its inputs. */
export function calibrate({ rows, agents, sessions, foreignTimes = [], now = Date.now(), notes = [], priceWeights = false }) {
  const parts = [];
  let untimed = 0;
  for (const a of agents) {
    const ttl = ttlOf(a.type);
    for (const m of a.messages) {
      if (Number.isFinite(m.t)) parts.push({ t: m.t, fam: familyOf(m.model), ...weightedParts(m.usage, ttl) });
      else untimed++;
    }
  }
  if (untimed) notes.push(`${untimed} message(s) without a timestamp are left out of the fit (a ctx-mirror copy without timestamps?)`);
  const readings = readingsFrom(rows, sessions);
  const intervals = buildIntervals(readings);
  const withW = (wr) => parts.map((m) => ({ ...m, w: m.rest + m.read * wr }));
  let rw = null;
  if (!priceWeights) {
    rw = fitReadWeight(intervals, withW(WEIGHTS.cache_read), foreignTimes);
    if (rw.note && rw.intervals > 0) notes.push(rw.note); // no interval at all: the pct_per_mtok note says so
  }
  const weights = rw?.accepted
    ? { ...WEIGHTS, cache_read: rw.w_read, fitted: true, cache_read_se: rw.se, cache_read_price: WEIGHTS.cache_read }
    : { ...WEIGHTS, fitted: false };
  const timed = withW(weights.cache_read);
  const stats = agents.map((a) => agentStats(a, weights)).filter(Boolean);
  const fit = fitRate(intervals, timed, foreignTimes);
  if (fit.pct_per_mtok === null) notes.push(`no usable interval of at least ${MIN_POINTS} points: pct_per_mtok needs more readings`);
  const mf = fitRateByModel(intervals, timed, foreignTimes);
  if (mf.note) notes.push(mf.note);
  const ats = rows.map((r) => Date.parse(r.at ?? '')).filter(Number.isFinite);
  return {
    version: 1,
    created_at: new Date(now).toISOString(),
    sessions,
    weights,
    ...(rw ? { read_weight_fit: rw } : {}),
    agents: groupStats(stats),
    pct_per_mtok: fit.pct_per_mtok,
    residual_pct: fit.residual_pct,
    pct_per_mtok_by_model: mf.k,
    pct_per_mtok_se: mf.se,
    model_fit: {
      fitted: mf.fitted,
      intervals: mf.intervals,
      min_intervals: MIN_MODEL_INTERVALS,
      rest_share: mf.rest_share,
      residual_pct: mf.residual_pct,
      gram_det: mf.gram_det,
      collinear: mf.collinear,
    },
    intervals: { used: fit.used, ...fit.dropped, min_points: MIN_POINTS },
    burn_pct: burnStats(stats, fit.pct_per_mtok, mf.k),
    samples: stats.filter((s) => s.type !== 'controller').length,
    first_at: ats.length ? new Date(Math.min(...ats)).toISOString() : null,
    last_at: ats.length ? new Date(Math.max(...ats)).toISOString() : null,
    notes,
  };
}

function parseArgs(argv) {
  const a = { log: null, sessionId: null, transcripts: null, out: null, write: true, priceWeights: false };
  const val = (k, v) => {
    if (v === undefined || v.startsWith('--')) throw new Error(`${k} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--log') a.log = val(k, argv[++i]);
    else if (k === '--session-id') a.sessionId = val(k, argv[++i]);
    else if (k === '--transcripts') a.transcripts = val(k, argv[++i]);
    else if (k === '--out') a.out = val(k, argv[++i]);
    else if (k === '--no-write') a.write = false;
    else if (k === '--price-weights') a.priceWeights = true;
    else throw new Error(`unknown argument: ${k}`);
  }
  if (!a.log) throw new Error('--log <usage-log.jsonl> is required');
  if (a.sessionId && !SAFE_ID.test(a.sessionId)) throw new Error('invalid --session-id');
  return a;
}

export function runCli(argv = process.argv.slice(2), env = process.env) {
  let a, rows;
  try {
    a = parseArgs(argv);
    rows = readJsonl(a.log);
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.code === 'ENOENT' ? 'log_not_found' : 'bad_args', detail: e.message }) + '\n');
    return 2;
  }
  const notes = [];
  const sessions = a.sessionId ? [a.sessionId] : [...new Set(rows.map((r) => r.session).filter((s) => typeof s === 'string' && SAFE_ID.test(s)))];
  if (!sessions.length) notes.push('the log names no session: pass --session-id, or log with tick.mjs/usage-gate.mjs --event');
  const tdir = a.transcripts ?? resolveConfigDir(env);
  const agents = [];
  for (const s of sessions) {
    const got = loadSession(tdir, s);
    if (got) agents.push(...got);
    else notes.push(`no transcripts for session ${s} under ${tdir} (sandbox without ~/.claude/projects? pass the ctx-mirror folder as --transcripts)`);
  }
  const res = calibrate({ rows, agents, sessions, foreignTimes: foreignSnapshotTimes(snapshotDir(env), sessions), notes, priceWeights: a.priceWeights });
  if (a.write) {
    const out = a.out ?? path.join(resolveConfigDir(env), 'nestor', 'calibration.json');
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(res, null, 2) + '\n');
      res.written = out;
    } catch (e) {
      res.notes.push(`not written to ${out}: ${e.code ?? e.message}`);
    }
  }
  process.stdout.write(JSON.stringify(res) + '\n');
  return 0;
}

// Compare real paths: Node resolves the ESM main through symlinks, process.argv[1] stays as given.
function isMainModule() {
  const self = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  }
}
if (isMainModule()) process.exitCode = runCli();
