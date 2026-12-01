// cost.mjs: what one brief (or one controller session) cost, from the run's usage log. Facts only.
//
//   node cost.mjs --log orchestration/usage-log.jsonl (--tag <tag> | --session-id <id>) [--json]
//
// --tag selects one work package across sessions: rows whose tag is <tag>, or, for <tag> = `<project>-<wp>`,
// any `<project>-<wp>-n<k>-<hex>`: every sub-orchestrator of that package (n1, n2, ...). The controller's own rows
// carry no tag; each is given to a package by order in its session: report, merge and tick rows to the package before it,
// spawn, wait and resume rows (and rows without an event) to the package after it. --session-id selects every row
// of one controller session.
//
// Counted from fresh gate readings only:
// - 5h points: the sum of rises inside each 5h window (same resets_at). A new window starts from its first
//   reading; use before that reading is not seen (the log has no reading at the reset itself).
// - 7d points: the same for the weekly reading; a new weekly window starts where weekly_resets_at changes or the
//   reading goes down.
// - wall minutes (first to last selected row, per session, summed), gate-wait minutes (sum of waited_min on `wait` rows), spawn and
//   report rows per agent type, NO-START and STOP verdicts.
// - usd: cost.total_cost_usd from the ctx-meter snapshot of each selected session (<config>/ctx-meter). It is
//   Claude Code's API-price estimate for the session and includes its sub-agents. A session that also ran other
//   packages, or without a readable snapshot, gives usd null (`usd=?`).
// Yield: usd_per_7d (USD per weekly point) and ratio_5h_7d.
//
// Output: one text line, e.g. `cost 5h=29 7d=4 wall=31m wait=0m agents=7 (gp 6, nestor 1) usd=8.2`
// (`nostart=` and `stop=` added when not 0); --json prints the JSON object instead.
// Exit 0 with a result (an empty selection gives zeros and a note), 2 on bad arguments or an unreadable log.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { snapshotDir } from './lib/config-dir.mjs';

const SAFE_ID = /^[A-Za-z0-9._-]+$/;
const WINDOW_SLACK_MS = 5 * 60_000;
const AFTER = /^(report:|merge$|tick$)/; // untagged rows that close the package before them
const SHORT = { 'general-purpose': 'gp', 'nestor:nestor': 'nestor', 'nestor:grunt': 'grunt', 'nestor:worker': 'worker' };

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);

export function readRows(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const r = JSON.parse(t);
      if (r && typeof r === 'object' && fin(Date.parse(r.at ?? ''))) out.push(r);
    } catch {
      /* skip malformed lines */
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** `want` is a full tag, or `<project>-<wp>`: then every `<project>-<wp>-n<k>-...` tag (not `<wp>-a`'s). */
export const tagMatches = (tag, want) =>
  typeof tag === 'string' && (tag === want || (tag.startsWith(`${want}-n`) && /^\d+(-|$)/.test(tag.slice(want.length + 2))));

/** The package tag each row belongs to (its own tag, or by order in its session for untagged rows). */
export function assignTags(rows) {
  const out = new Map();
  const bySession = new Map();
  for (const r of rows) {
    const k = typeof r.session === 'string' ? r.session : '';
    if (!bySession.has(k)) bySession.set(k, []);
    bySession.get(k).push(r);
  }
  for (const list of bySession.values()) {
    let prev = null;
    const pending = [];
    for (const r of list) {
      if (typeof r.tag === 'string' && r.tag) {
        for (const p of pending) out.set(p, r.tag);
        pending.length = 0;
        out.set(r, r.tag);
        prev = r.tag;
      } else if (prev && AFTER.test(r.event ?? '') && !pending.length) out.set(r, prev);
      else pending.push(r);
    }
    for (const p of pending) out.set(p, prev); // nothing after them: they stay with the last package
  }
  return out;
}

/** Sum of rises between fresh readings in one window (`sameWindow(a, b)`); a reading that goes down starts anew. */
export function risePoints(rows, field, sameWindow) {
  let total = 0;
  let prev = null;
  for (const r of rows) {
    if (r.fresh !== true || !fin(r[field])) continue;
    if (prev && sameWindow(prev, r) && r[field] >= prev[field]) total += r[field] - prev[field];
    prev = r;
  }
  return total;
}

const same5h = (a, b) => {
  const x = Date.parse(a.resets_at ?? ''), y = Date.parse(b.resets_at ?? '');
  return fin(x) && fin(y) && Math.abs(x - y) <= WINDOW_SLACK_MS;
};
const sameWeek = (a, b) => {
  const x = Date.parse(a.weekly_resets_at ?? ''), y = Date.parse(b.weekly_resets_at ?? '');
  return !(fin(x) && fin(y)) || Math.abs(x - y) <= WINDOW_SLACK_MS;
};

/** First to last row per session, summed: the gap between two sessions of one package is not run time. */
function wallMs(rows) {
  const span = new Map();
  for (const r of rows) {
    const t = Date.parse(r.at), k = r.session ?? '';
    const s = span.get(k);
    span.set(k, s ? [Math.min(s[0], t), Math.max(s[1], t)] : [t, t]);
  }
  return [...span.values()].reduce((n, [a, b]) => n + b - a, 0);
}

/** total_cost_usd of one session's ctx-meter snapshot, or null. */
export function snapshotCost(dir, session) {
  if (!SAFE_ID.test(session)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, `snapshot-${session}.json`), 'utf8'));
    return fin(j?.cost?.total_cost_usd) ? j.cost.total_cost_usd : null;
  } catch {
    return null;
  }
}

/** The cost of the selected rows. Pure apart from `costOf(session)`. */
export function cost({ rows, tag = null, sessionId = null, costOf = () => null }) {
  const notes = [];
  const owner = tag ? assignTags(rows) : null;
  const sel = rows.filter((r) => (sessionId ? r.session === sessionId : true) && (tag ? tagMatches(owner.get(r), tag) : true));
  const sessions = [...new Set(sel.map((r) => r.session).filter((s) => typeof s === 'string'))];
  const agents = {};
  let resumes = 0;
  for (const r of sel) {
    const m = /^(spawn|report):(.+)$/.exec(r.event ?? '');
    if (m) {
      const a = (agents[m[2]] ??= { spawns: 0, reports: 0 });
      a[m[1] === 'spawn' ? 'spawns' : 'reports']++;
    } else if (r.event === 'resume') resumes++;
  }
  // An agent shows as a spawn row (controller) or a report row (sub-orchestrator, per worker report). A resumed
  // sub-orchestrator reports twice for one spawn.
  const count = (t, a) => Math.max(a.spawns, a.reports - (t === 'nestor:nestor' ? resumes : 0));
  const by = Object.fromEntries(Object.entries(agents).map(([t, a]) => [t, count(t, a)]).sort((x, y) => y[1] - x[1]));
  const times = sel.map((r) => Date.parse(r.at));
  const five = risePoints(sel, 'five_hour', same5h);
  const week = risePoints(sel, 'seven_day', sameWeek);
  let usd = null;
  if (sessions.length) {
    const shared = tag && rows.some((r) => sessions.includes(r.session) && !tagMatches(owner.get(r), tag));
    const costs = sessions.map((s) => costOf(s));
    if (shared) notes.push('a selected session also ran other work packages: its USD cannot be split, usd is null');
    else if (costs.some((c) => c === null)) notes.push('no readable ctx-meter snapshot with a cost for every session: usd is null');
    else usd = costs.reduce((s, c) => s + c, 0);
  }
  if (!sel.length) notes.push(tag ? `no log row for tag ${tag}` : `no log row for session ${sessionId}`);
  return {
    tag,
    session_id: sessionId,
    sessions,
    rows: sel.length,
    five_hour_points: five,
    seven_day_points: week,
    wall_min: Math.round(wallMs(sel) / 60_000),
    wait_min: Math.round(sel.reduce((s, r) => s + (r.event === 'wait' && fin(r.waited_min) ? r.waited_min : 0), 0)),
    agents: Object.values(by).reduce((s, n) => s + n, 0),
    agents_by_type: by,
    events: agents,
    resumes,
    no_start: sel.filter((r) => r.verdict === 'NO-START').length,
    stop: sel.filter((r) => r.verdict === 'STOP').length,
    usd: r2(usd),
    usd_per_7d: week > 0 && usd !== null ? r2(usd / week) : null,
    ratio_5h_7d: week > 0 ? r1(five / week) : null,
    first_at: times.length ? new Date(Math.min(...times)).toISOString() : null,
    last_at: times.length ? new Date(Math.max(...times)).toISOString() : null,
    notes,
  };
}

export function costLine(c) {
  const types = Object.entries(c.agents_by_type).map(([t, n]) => `${SHORT[t] ?? t} ${n}`).join(', ');
  const p = [`cost 5h=${c.five_hour_points}`, `7d=${c.seven_day_points}`, `wall=${c.wall_min}m`, `wait=${c.wait_min}m`];
  p.push(`agents=${c.agents}${types ? ` (${types})` : ''}`, `usd=${c.usd === null ? '?' : r1(c.usd)}`);
  if (c.no_start) p.push(`nostart=${c.no_start}`);
  if (c.stop) p.push(`stop=${c.stop}`);
  return p.join(' ');
}

function parseArgs(argv) {
  const a = { log: null, tag: null, sessionId: null, json: false };
  const val = (k, v) => {
    if (v === undefined || v.startsWith('--')) throw new Error(`${k} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--log') a.log = val(k, argv[++i]);
    else if (k === '--tag') a.tag = val(k, argv[++i]);
    else if (k === '--session-id') a.sessionId = val(k, argv[++i]);
    else if (k === '--json') a.json = true;
    else throw new Error(`unknown argument: ${k}`);
  }
  if (!a.log) throw new Error('--log <usage-log.jsonl> is required');
  if (!a.tag === !a.sessionId) throw new Error('use exactly one of --tag, --session-id');
  if (a.sessionId && !SAFE_ID.test(a.sessionId)) throw new Error('invalid --session-id');
  return a;
}

export function runCli(argv = process.argv.slice(2), env = process.env) {
  let a, rows;
  try {
    a = parseArgs(argv);
    rows = readRows(a.log);
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.code === 'ENOENT' ? 'log_not_found' : 'bad_args', detail: e.message }) + '\n');
    return 2;
  }
  const dir = snapshotDir(env);
  const c = cost({ rows, tag: a.tag, sessionId: a.sessionId, costOf: (s) => snapshotCost(dir, s) });
  process.stdout.write((a.json ? JSON.stringify(c) : costLine(c)) + '\n');
  return 0;
}

function isMainModule() {
  const self = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
  }
}
if (isMainModule()) process.exitCode = runCli();
