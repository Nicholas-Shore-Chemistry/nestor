// usage-gate.mjs: 5h/weekly usage gate for NestOr runs.
// Reads ctx-meter's statusline snapshots (<config>/ctx-meter/snapshot-*.json), which hold the
// account-wide plan rate limits, and the NestOr user config (<config>/nestor/config.json).
// Facts and a verdict; no model involved.
//
//   node usage-gate.mjs --path slow|fast --action orch|worker|opus [--wait] [--max-wait-min n]
//                       [--poll-sec n] [--log <file>] [--brief] [--lower-bound]
//                       [--event <e>] [--tag <tag>] [--session-id <id>]
//
// --event, --tag and --session-id go into the log line only (scripts/calibrate.mjs reads them):
// event is spawn:<type>, report:<type>, merge, wait, keepwarm (a keep-warm chunk), resume or tick; session falls back to
// CLAUDE_CODE_SESSION_ID. They never change the verdict or stdout.
//
// --brief prints one short line instead of the JSON (see briefLine); tick.mjs adds the context fields.
// --lower-bound (for tools/launcher, outside a session): a stale 5h reading of a window that has not reset is a
// lower bound, so one that already blocks gives NO-START or STOP (fresh: false); one that does not stays NO-DATA.
//
// Verdicts (stdout, one JSON line): GO (exit 0), NO-START (10), STOP (11), NO-DATA (12), ERROR (2).
// Weekly: NO-START at weekly.start for --action orch only (no new work package), STOP at weekly.stop for every
// action. resets_at / wait_min belong to the blocking window; weekly_resets_at is always the weekly reset.
// The lines move with time (effectiveLines): weekly burn-down in the last weekly.burnDown.hours before the weekly
// reset, the 5h late window in the last fiveHour.lateMin minutes before the 5h reset. Every result carries
// weekly_hours_left, weekly_pace_pct, burn_down, late_window and the lines in use (null when not computed).
// With --wait the script blocks until GO (exit 0), or, when the window resets during the wait, NO-DATA (exit 12), or the max wait (TIMEOUT, exit 3).
// Run --wait in the background so the waiting costs no model turns.
// In a non-interactive session (claude -p or an SDK host: CLAUDE_CODE_ENTRYPOINT starts with "sdk-") --wait
// does not block: it prints the verdict at once with headless: true and wait_skipped: "headless", so a
// headless controller reports and stops instead of hanging. NESTOR_HEADLESS_WAIT=1 restores the wait and
// then prints headless: false, so the rules wait as in an interactive session.
// Every verdict line also carries `now` (ISO time), so callers need no `date` command. --log creates
// the log's parent folder if it is missing (one level only), so callers need no `mkdir`.
// A --wait result also carries `slept_min` (minutes the host slept during the wait) and `inhibit`: ok (this
// script holds a sleep lock while it waits), external (a fresh nestor-awake heartbeat at gate.awakeFile),
// unavailable (no lock possible here) or off (gate.inhibitSleep false, headless, or an ERROR).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sleepTracker, startInhibitor } from './lib/awake.mjs';
import { snapshotDir } from './lib/config-dir.mjs';
import { DEFAULTS, loadConfig, WARN_UNREADABLE, WARN_LOAD_FAILED, WARN_STILL_INVALID } from './lib/nestor-config.mjs';

export { snapshotDir };

export const HINTS = {
  noData:
    'Is ctx-meter wired as the statusline? Run /ctx-meter:setup, then /nestor:setup. ' +
    'Without plan limit data (API key), set gate.enabled=false with /nestor:config.',
  stale: 'Snapshots refresh only while a session runs with statusLine.refreshInterval set; run /nestor:setup.',
  noFiveHour: 'If your plan has no 5h limit, set gate.fiveHour.enabled=false with /nestor:config.',
  noWindows: 'No usage windows found; set gate.enabled=false with /nestor:config to run without the gate.',
  needsReading:
    'Any model turn in a session brings a new reading within about a minute; take a turn, then run the gate again.',
};

const ACTIONS = ['orch', 'worker', 'opus'];
const PATHWAYS = ['slow', 'fast'];
// A snapshot dated further ahead than this clock skew is not trusted as fresh.
const MAX_SKEW_MS = 5 * 60_000;
const isFresh = (t, now, freshMs) => now - t <= freshMs && t - now <= MAX_SKEW_MS;

function readSnapshots(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.startsWith('snapshot') && f.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const t = Date.parse(s?.updated_at);
      if (Number.isFinite(t) && s?.rate_limits && typeof s.rate_limits === 'object') out.push({ s, t });
    } catch {
      /* skip unreadable */
    }
  }
  return out;
}

// One rate-limit window (five_hour or seven_day) across all snapshots.
// Usage only rises inside a window, so among snapshots of the newest window take the max.
// A window whose resets_at has passed has reset, but usage may have been spent since (another
// session, claude.ai): it is no reading of the current window. It comes back with passed: true
// and the caller asks for a new reading; its pct is null, since there is no number for it.
function windowReading(snaps, key, now, freshMs) {
  const rows = snaps
    .map(({ s, t }) => ({
      t,
      pct: s.rate_limits?.[key]?.used_percentage,
      reset: Date.parse(s.rate_limits?.[key]?.resets_at ?? ''),
    }))
    .filter((r) => typeof r.pct === 'number' && Number.isFinite(r.pct) && Number.isFinite(r.reset));
  if (!rows.length) return null;
  const newestReset = Math.max(...rows.map((r) => r.reset));
  if (newestReset <= now) return { pct: null, reset: null, fresh: false, age_s: null, passed: true };
  const same = rows.filter((r) => Math.abs(r.reset - newestReset) <= 5 * 60_000);
  const freshRows = same.filter((r) => isFresh(r.t, now, freshMs));
  const pool = freshRows.length ? freshRows : same;
  return {
    pct: Math.max(...pool.map((r) => r.pct)),
    reset: newestReset,
    fresh: freshRows.length > 0,
    age_s: Math.round((now - Math.max(...pool.map((r) => r.t))) / 1000),
  };
}

const HOUR_MS = 3600_000;
const round1 = (x) => Math.round(x * 10) / 10;

/**
 * The lines in use for one call, from the static config and the time left to each reset. Pure.
 * `week` and `five` are window readings ({ pct, reset, passed }) or null.
 * - Weekly burn-down: in the last `weekly.burnDown.hours` before the weekly reset the stop line rises from
 *   `weekly.stop` (24 h or more left) linearly to `burnDown.stopMax` at the reset. Burn-down is open when the
 *   7d reading is at least `burnDown.minHeadroom` points below that stop line; then the weekly start line equals it.
 *   The raised stop line holds without the headroom, so work that burn-down started is not stopped when it closes.
 * - 5h late window: at most `fiveHour.lateMin` minutes before the 5h reset each start line becomes
 *   max(static, stop - lateMarginPct). The 5h stop line and killWorkers never change.
 * `opensAt` (ms or null): when burn-down will open, if it is off now and will open before the reset.
 * Returns { hoursLeft, pacePct, burnDown, opensAt, lateWindow, lines: { orch, worker, opus, stop, weekly_start, weekly_stop } }.
 */
export function effectiveLines(config, week, five, now, pathway = 'slow') {
  const th = config.fiveHour[pathway];
  const wk = config.weekly;
  const bd = wk.burnDown;
  const live = (w) => w && !w.passed && Number.isFinite(w.reset) && w.reset > now;
  const hoursLeft = live(week) ? (week.reset - now) / HOUR_MS : null;
  let weeklyStop = wk.stop;
  let burnDown = false;
  if (bd.enabled && hoursLeft !== null && hoursLeft <= bd.hours) {
    if (hoursLeft < 24) weeklyStop = round1(wk.stop + (bd.stopMax - wk.stop) * (1 - hoursLeft / 24));
    burnDown = typeof week.pct === 'number' && weeklyStop - week.pct >= bd.minHeadroom;
  }
  // When burn-down is off now but will open before the weekly reset (usage only rises, so this is the earliest
  // time): the hour mark at which the raised stop line first gives minHeadroom over the current reading.
  let opensAt = null;
  if (bd.enabled && hoursLeft !== null && !burnDown && typeof week.pct === 'number') {
    const need = week.pct + bd.minHeadroom;
    const hNeed = need <= wk.stop ? Infinity : need <= bd.stopMax ? 24 * (1 - (need - wk.stop) / (bd.stopMax - wk.stop)) : null;
    const hOpen = hNeed === null ? null : Math.min(bd.hours, hNeed);
    if (hOpen !== null && hOpen > 0 && hOpen < hoursLeft) opensAt = week.reset - Math.floor(hOpen * 60) * 60_000;
  }
  const late = config.fiveHour.lateMin > 0 && live(five) && five.reset - now <= config.fiveHour.lateMin * 60_000;
  const start = (a) => (late ? Math.max(th[a], th.stop - config.fiveHour.lateMarginPct) : th[a]);
  return {
    hoursLeft: hoursLeft === null ? null : round1(hoursLeft),
    pacePct: hoursLeft === null ? null : Math.round(wk.stop * Math.min(1, Math.max(0, 1 - hoursLeft / 168))),
    burnDown,
    opensAt,
    lateWindow: Boolean(late),
    lines: {
      orch: start('orch'),
      worker: start('worker'),
      opus: start('opus'),
      stop: th.stop,
      weekly_start: burnDown ? weeklyStop : wk.start,
      weekly_stop: weeklyStop,
    },
  };
}

/**
 * Gate verdict for one spawn. `config` is a loaded NestOr config (see lib/nestor-config.mjs).
 * Returns a GateResult; `config_source` is filled in by the caller that loaded the config.
 */
export function evaluate({ pathway = 'slow', action = 'worker', now = Date.now(), dir, config = DEFAULTS, configSource = null, lowerBound = false } = {}) {
  const base = {
    verdict: null,
    reason: null,
    hint: null,
    path: pathway,
    action,
    five_hour: null,
    seven_day: null,
    resets_at: null,
    wait_min: null,
    fresh: false,
    age_s: null,
    kill_workers: false,
    needs_reading: false,
    five_hour_enabled: config?.gate?.fiveHour?.enabled !== false,
    weekly_hours_left: null,
    weekly_pace_pct: null,
    burn_down: false,
    late_window: false,
    lines: null,
    config_source: configSource,
  };
  if (!PATHWAYS.includes(pathway) || !ACTIONS.includes(action))
    return { ...base, verdict: 'ERROR', reason: `bad --path/--action: ${pathway}/${action}` };
  if (config.gate.enabled === false) return { ...base, verdict: 'GO', reason: 'gate disabled (gate.enabled=false)' };

  const freshMs = config.gate.freshMin * 60_000;
  const snaps = readSnapshots(dir ?? snapshotDir());
  const five = windowReading(snaps, 'five_hour', now, freshMs);
  const week = windowReading(snaps, 'seven_day', now, freshMs);
  const fromWindow = (w) => ({
    resets_at: w?.reset ? new Date(w.reset).toISOString() : null,
    wait_min: w?.reset ? Math.max(0, Math.ceil((w.reset - now) / 60_000)) : null,
    fresh: w?.fresh ?? false,
    age_s: w?.age_s ?? null,
  });
  const fiveOn = base.five_hour_enabled;
  // Burn-down and the late window move the lines; with the 5h switch off there is no 5h line to move.
  const eff = effectiveLines(config, week, fiveOn ? five : null, now, pathway);
  const th = eff.lines;
  const wk = { start: th.weekly_start, stop: th.weekly_stop };
  const bdTxt = eff.burnDown ? ', burn-down' : '';
  const lateTxt = eff.lateWindow ? ' late window' : '';
  // With the 5h switch off, freshness, resets_at and wait_min come from the weekly reading.
  const res = {
    ...base,
    weekly_hours_left: eff.hoursLeft,
    weekly_pace_pct: eff.pacePct,
    burn_down: eff.burnDown,
    late_window: eff.lateWindow,
    lines: th,
    five_hour: five?.pct ?? null,
    seven_day: week?.pct ?? null,
    ...fromWindow(fiveOn ? five : week),
    weekly_resets_at: week?.reset ? new Date(week.reset).toISOString() : null,
  };
  const noData = (reason, hint) => ({ ...res, verdict: 'NO-DATA', reason, hint });
  const needsReading = (what) => ({
    ...res,
    verdict: 'NO-DATA',
    reason: `no reading since the ${what} reset`,
    hint: HINTS.needsReading,
    needs_reading: true,
    fresh: false,
  });

  if (!snaps.length) return noData('no snapshot with rate limits', HINTS.noData);

  // Weekly verdict: `weekly.start` holds back new work packages only (--action orch); `weekly.stop` stops every
  // action. Usage only rises inside a window, so a stale weekly reading over a line still blocks, and no 5h
  // reading can lift it: the block, with the weekly reset, comes before the 5h freshness checks.
  const off = fiveOn ? '' : '; 5h off';
  const weekBlock =
    !week || week.passed
      ? null
      : week.pct >= wk.stop
        ? { verdict: 'STOP', reason: `7d ${week.pct}% >= ${wk.stop}% (weekly stop${off})` }
        : action === 'orch' && week.pct >= wk.start
          ? { verdict: 'NO-START', reason: `7d ${week.pct}% >= ${wk.start}% (weekly start${bdTxt}${off})` }
          : null;
  // A weekly NO-START that burn-down will lift ends when burn-down opens, not at the weekly reset: resets_at and
  // wait_min name that time, so a launcher or a controller that waits for them wakes in time.
  const weekWin = weekBlock?.verdict === 'NO-START' && eff.opensAt ? { ...week, reset: eff.opensAt } : week;
  if (weekWin !== week) weekBlock.reason += `; burn-down from ${new Date(eff.opensAt).toISOString().slice(0, 16)}Z`;
  const weekly = (b) => ({ ...res, ...fromWindow(weekWin), ...b });

  if (!fiveOn) {
    if (!week) return noData('no weekly window in rate limits', HINTS.noWindows);
    // A passed weekly reset says nothing about usage since, however fresh the snapshot is.
    if (week.passed) return needsReading('weekly');
    if (weekBlock) return weekly(weekBlock);
    if (!week.fresh) return noData('snapshot stale', HINTS.stale);
    const line = action === 'orch' ? wk.start : wk.stop;
    return { ...res, verdict: 'GO', reason: `7d ${week.pct}% < ${line}% (${eff.burnDown ? 'burn-down, ' : ''}5h off)` };
  }

  if (!five) return week ? noData('no 5h window in rate limits', HINTS.noFiveHour) : noData('no usage windows in rate limits', HINTS.noWindows);
  if (week?.passed) return needsReading('weekly');
  // --lower-bound: usage only rises, so a stale 5h reading that already blocks still blocks.
  const fiveLow = lowerBound && !five.passed && !five.fresh && five.pct >= th[action];
  if (weekBlock && (five.passed || (!five.fresh && !fiveLow))) return weekly(weekBlock);
  if (five.passed) return needsReading('5h');
  if (!five.fresh && !fiveLow) return noData('snapshot stale', HINTS.stale);

  // A stale lower bound kills nothing: no session is running to kill workers in.
  res.kill_workers = !fiveLow && five.pct >= config.fiveHour.killWorkers;
  const low = fiveLow ? ' (stale 5h, lower bound)' : '';
  const weekTxt = week ? `${week.pct}%` : '?';
  const fiveStop = five.pct >= th.stop;
  const fiveBlock = five.pct >= th[action];
  // Both lines blocking: report the later reset, the first time both can have cleared.
  const both = (b) => (weekWin.reset > five.reset ? weekly(b) : { ...res, ...b });
  if (fiveStop || weekBlock?.verdict === 'STOP') {
    const b = { verdict: 'STOP', reason: `5h ${five.pct}% (stop ${th.stop}%), 7d ${weekTxt} (stop ${wk.stop}%)${low}` };
    if (!weekBlock) return { ...res, ...b };
    return fiveBlock ? both(b) : weekly(b);
  }
  if (fiveBlock) {
    const b = { verdict: 'NO-START', reason: `5h ${five.pct}% >= ${th[action]}% (${action}${lateTxt})${low}` };
    return weekBlock ? both(b) : { ...res, ...b };
  }
  if (weekBlock) return weekly(weekBlock);
  const line = action === 'orch' ? `${wk.start}% (weekly start${bdTxt})` : `${wk.stop}% (weekly stop${bdTxt})`;
  const fiveLine = `${th[action]}%${eff.lateWindow ? ' (late window)' : ''}`;
  return { ...res, verdict: 'GO', reason: `5h ${five.pct}% < ${fiveLine}, 7d ${weekTxt} < ${line}` };
}

/** Reason prefix that tells the user the config was not used as written ('' when it was). */
export function configNote(loaded) {
  const parts = [];
  if (loaded.errors.length)
    parts.push(`config: ${loaded.errors.length} invalid value(s) replaced by defaults (${loaded.errors[0]})`);
  for (const w of [WARN_UNREADABLE, WARN_LOAD_FAILED, WARN_STILL_INVALID]) if (loaded.warnings.includes(w)) parts.push(w);
  return parts.map((p) => `${p}; `).join('');
}

/** evaluate() with the config loaded from env and the config note applied to the reason. */
export function evaluateWithConfig({ pathway, action, now = Date.now(), env = process.env, loaded = loadConfig(env), lowerBound = false }) {
  const res = evaluate({
    pathway,
    action,
    now,
    lowerBound,
    dir: snapshotDir(env),
    config: loaded.config,
    configSource: loaded.source,
  });
  return { ...res, reason: configNote(loaded) + res.reason };
}

const num1 = (x) => (typeof x === 'number' && Number.isFinite(x) ? String(Math.round(x * 10) / 10) : '?');
const minIso = (iso) => (typeof iso === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) ? iso.slice(0, 16) + 'Z' : '?');

/**
 * One short line for a verdict result, fixed order:
 * `GO 5h=37 7d=17 reset=2026-11-13T11:40Z wait=212 [ctx=87k turns=41] kill=0 now=2026-11-13T08:28Z`.
 * Non-GO adds `wreset=<weekly reset>` after `reset=` when the two differ (GO keeps the line short; the JSON
 * always has weekly_resets_at), and `reason="..."`; NO-DATA with needs_reading adds `needs_reading=1`;
 * headless adds `headless=1`; weekly burn-down open adds `bd=1`, the 5h late window `late=1` (both after `now=`,
 * only when true). Example: `NO-START 5h=66 7d=40 reset=2026-11-13T11:40Z wreset=2026-11-17T00:00Z ...`.
 * `ctx` is the optional context reading ({ k, turns }, or null for `ctx=?`); omit it (undefined) for no ctx fields.
 */
export function briefLine(res, now = new Date().toISOString(), ctx) {
  const p = [res.verdict];
  if (res.verdict === 'ERROR') return `ERROR reason=${JSON.stringify(res.reason ?? '')} now=${now.slice(0, 16)}Z`;
  p.push(`5h=${num1(res.five_hour)}`, `7d=${num1(res.seven_day)}`, `reset=${minIso(res.resets_at)}`);
  const wreset = minIso(res.weekly_resets_at);
  if (res.verdict !== 'GO' && wreset !== '?' && wreset !== minIso(res.resets_at)) p.push(`wreset=${wreset}`);
  p.push(`wait=${num1(res.wait_min)}`);
  if (ctx !== undefined) p.push(ctx ? `ctx=${ctx.k}k turns=${ctx.turns ?? '?'}` : 'ctx=?');
  p.push(`kill=${res.kill_workers ? 1 : 0}`, `now=${now.slice(0, 16)}Z`);
  if (res.burn_down === true) p.push('bd=1');
  if (res.late_window === true) p.push('late=1');
  if (res.slept_min > 0) p.push(`slept=${res.slept_min}`);
  if (typeof res.inhibit === 'string') p.push(`inhibit=${res.inhibit}`);
  if (res.verdict === 'NO-DATA' && res.needs_reading) p.push('needs_reading=1');
  if (res.headless === true) p.push('headless=1');
  if (res.verdict !== 'GO') p.push(`reason=${JSON.stringify(res.reason ?? '')}`);
  return p.join(' ');
}

/** Poll delay for --wait, clamped so it can neither busy-loop nor overflow the timer. */
export function pollDelayMs(pollSec) {
  const ms = Number(pollSec) * 1000;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 100), 2_147_483_647) : 100;
}

/** Sleep for one --wait poll: the poll delay, but never past the time left before maxWaitMin. */
export function waitDelayMs(pollSec, remainingMs) {
  const left = Number.isFinite(remainingMs) ? Math.max(remainingMs + 50, 100) : Infinity;
  return Math.min(pollDelayMs(pollSec), left);
}

/** True in a non-interactive session: claude -p reports CLAUDE_CODE_ENTRYPOINT=sdk-cli, SDK hosts sdk-*. */
export function isHeadless(env = process.env) {
  return /^sdk-/.test(String(env.CLAUDE_CODE_ENTRYPOINT ?? ''));
}

export const CODES = { GO: 0, 'NO-START': 10, STOP: 11, 'NO-DATA': 12, ERROR: 2, TIMEOUT: 3 };

function parseArgs(argv, config) {
  const a = {
    pathway: 'slow',
    action: 'worker',
    wait: false,
    maxWaitMin: config.gate.maxWaitMin,
    pollSec: config.gate.pollSec,
    log: null,
    brief: false,
    event: null,
    tag: null,
    sessionId: null,
    lowerBound: false,
  };
  const num = (k, v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${k} needs a positive number`);
    return n;
  };
  const val = (k, v) => {
    if (v === undefined || v.startsWith('--')) throw new Error(`${k} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--path') a.pathway = val(k, argv[++i]);
    else if (k === '--action') a.action = val(k, argv[++i]);
    else if (k === '--wait') a.wait = true;
    else if (k === '--max-wait-min') a.maxWaitMin = num(k, argv[++i]);
    else if (k === '--poll-sec') a.pollSec = num(k, argv[++i]);
    else if (k === '--log') a.log = val(k, argv[++i]);
    else if (k === '--brief') a.brief = true;
    else if (k === '--lower-bound') a.lowerBound = true;
    else if (k === '--event') a.event = parseEvent(val(k, argv[++i]));
    else if (k === '--tag') a.tag = val(k, argv[++i]);
    else if (k === '--session-id') a.sessionId = val(k, argv[++i]);
    else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

const EVENT = /^(?:(?:spawn|report):[A-Za-z0-9._:-]{1,40}|merge|wait|keepwarm|resume|tick)$/;

/** The --event value, or an Error naming the allowed forms. */
export function parseEvent(v) {
  if (!EVENT.test(v)) throw new Error(`--event must be spawn:<type>, report:<type>, merge, wait, keepwarm, resume or tick (got ${JSON.stringify(v)})`);
  return v;
}

/** Log fields that say who read the gate and why: tag, session, event (null ones left out). */
export function logMeta({ tag = null, sessionId = null, event = null } = {}, env = process.env) {
  const s = sessionId ?? (typeof env.CLAUDE_CODE_SESSION_ID === 'string' && env.CLAUDE_CODE_SESSION_ID !== '' ? env.CLAUDE_CODE_SESSION_ID : null);
  const m = {};
  if (tag) m.tag = tag;
  if (s) m.session = s;
  if (event) m.event = event;
  return m;
}

export function log(file, res, meta = {}) {
  if (!file) return;
  try {
    // A fresh project has no orchestration/ folder yet: create the parent so callers never need mkdir.
    // One missing level only, so a mistyped path (a name where a folder was meant) fails quietly
    // instead of planting a stray folder tree.
    const dir = path.dirname(path.resolve(file));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...meta, ...res }) + '\n');
  } catch {
    /* logging is best effort */
  }
}

/** Releases the inhibitor and exits on SIGINT/SIGTERM; returns a function that removes the handlers. */
function onSignals(release) {
  const handlers = ['SIGINT', 'SIGTERM'].map((sig) => {
    const h = () => {
      release();
      process.exit(sig === 'SIGINT' ? 130 : 143);
    };
    process.once(sig, h);
    return [sig, h];
  });
  return () => {
    for (const [sig, h] of handlers) process.removeListener(sig, h);
  };
}

/**
 * The --wait loop. `deps` is a test seam: { inhibitor, tracker, sleep, nowMs, started, onSignals }.
 * Returns the final result (with waited_min, slept_min and inhibit) and its exit code.
 */
export async function waitLoop({ first, check, a, headless, config, env = process.env, deps = {} }) {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const started = deps.started ?? nowMs();
  const tracker = deps.tracker ?? sleepTracker();
  let res = first;
  // A reset that passes during the wait ends it at once: a waiting session makes no turns, so
  // only the caller's next turn can bring the new reading. If the first check already needed a
  // reading, the caller has just taken a turn: keep polling as for any other verdict.
  const firstNeeded = res.needs_reading === true;
  // Every --wait holds the lock (an ERROR, a bad argument, waits for nothing); a GO at once releases it right away.
  const inh = res.verdict !== 'ERROR'
    ? await (deps.inhibitor ?? startInhibitor)({
        // NESTOR_INHIBIT_SLEEP=0 can only turn the inhibitor off (the test suites set it, so CI never starts one).
        enabled: config.gate.inhibitSleep === true && env.NESTOR_INHIBIT_SLEEP !== '0',
        headless,
        awakeFile: config.gate.awakeFile,
      })
    : { state: 'off', release() {} };
  const dropSignals = (deps.onSignals ?? onSignals)(inh.release);
  const done = (r) => ({ ...r, waited_min: Math.round((nowMs() - started) / 60_000), slept_min: tracker.sleptMin(), inhibit: inh.state });
  try {
    while (res.verdict !== 'GO' && res.verdict !== 'ERROR') {
      if (res.needs_reading && !firstNeeded) break;
      if (nowMs() - started > a.maxWaitMin * 60_000) return { res: done({ ...res, verdict: 'TIMEOUT' }), code: 3 };
      const ms = waitDelayMs(a.pollSec, a.maxWaitMin * 60_000 - (nowMs() - started));
      tracker.beforePoll(ms);
      await sleep(ms);
      tracker.afterPoll();
      res = { ...check(), headless };
    }
    return { res: done(res), code: CODES[res.verdict] ?? 2 };
  } finally {
    inh.release();
    dropSignals();
  }
}

export async function runCli(argv = process.argv.slice(2), env = process.env) {
  const loaded = loadConfig(env);
  for (const w of loaded.warnings) process.stderr.write(`nestor config: ${w}\n`);
  let a;
  try {
    a = parseArgs(argv, loaded.config);
  } catch (e) {
    const err = { verdict: 'ERROR', reason: e.message, now: new Date().toISOString() };
    process.stdout.write((argv.includes('--brief') ? briefLine(err, err.now) : JSON.stringify(err)) + '\n');
    return 2;
  }
  const out = (r) => {
    const now = new Date().toISOString();
    process.stdout.write((a.brief ? briefLine(r, now) : JSON.stringify({ ...r, now })) + '\n');
  };
  const check = () => evaluateWithConfig({ pathway: a.pathway, action: a.action, env, loaded, lowerBound: a.lowerBound });
  const started = Date.now();
  const headless = isHeadless(env) && env.NESTOR_HEADLESS_WAIT !== '1';
  let res = { ...check(), headless };
  if (a.wait && headless && res.verdict !== 'GO' && res.verdict !== 'ERROR') {
    // A foreground wait hangs its caller, and a headless run writes no snapshots of its own, so a long
    // wait gets fresh readings only while an interactive session is open elsewhere.
    // Fail safe: never GO here, only the verdict, so the caller writes its resume point and stops.
    res = { ...res, wait_skipped: 'headless', slept_min: 0, inhibit: 'off' };
    log(a.log, res, logMeta(a, env));
    out(res);
    return CODES[res.verdict] ?? 2;
  }
  log(a.log, res, logMeta(a, env));
  if (a.wait) {
    const r = await waitLoop({ first: res, check, a, headless, config: loaded.config, env, deps: { started } });
    log(a.log, r.res, logMeta(a, env));
    out(r.res);
    return r.code;
  }
  out(res);
  return CODES[res.verdict] ?? 2;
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
if (isMainModule()) process.exitCode = await runCli();
