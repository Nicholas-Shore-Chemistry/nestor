#!/usr/bin/env bash
# nestor-next: starts the next NestOr session only when the usage gate is open, and waits in the shell (no model
# turns) while it is closed. Reads the gate with `usage-gate.mjs --lower-bound`: outside a session the ctx-meter
# snapshots may be stale, and a stale reading of a window that has not reset is a lower bound (usage only rises).
# If that lower bound already blocks, sleep until the blocking window's reset plus 2 minutes, then read again.
# Otherwise start `claude` interactively in the project dir with `/nestor:run <path>` as the first prompt; its first
# gate call takes a fresh reading. Never `-p`: a headless session writes no snapshots.
# Each shell wait appends one line to <project>/orchestration/usage-log.jsonl (event launcher-wait: start, end,
# waited_min, verdict, reason), also when the wait is cut short by Ctrl-C or SIGTERM; `cost.mjs --windows` counts it.
set -euo pipefail

MARGIN_S=120
TICK_S=${NESTOR_NEXT_TICK:-60}
PATHWAY=slow
MAX_WAIT_H=168
DRY=0
ROOT=${NESTOR_ROOT:-}
EXTRA=()

usage() {
  cat <<EOF
Usage: nestor-next <project dir> <brief or queue path> [--path slow|fast] [--max-wait-h <n>] [--root <plugin dir>]
                   [--dry-run] [-- <claude options>]

  --path <p>        gate pathway, slow (default) or fast
  --max-wait-h <n>  give up (exit 3) if the start would be more than n hours away (default 168)
  --root <dir>      the nestor plugin folder (default: plugins/nestor of the repo this script is in, or NESTOR_ROOT)
  --dry-run         print the gate line and the decision with the planned start time; start nothing
  -- <options>      passed to claude before the prompt, e.g. -- --plugin-dir <dir>
EOF
}

die() { echo "nestor-next: $1" >&2; exit "${2:-2}"; }
need() { [ "$1" -ge 2 ] || die "$2 needs a value"; }

POS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --path) need $# "$1"; PATHWAY=$2; shift 2 ;;
    --max-wait-h) need $# "$1"; MAX_WAIT_H=$2; shift 2 ;;
    --root) need $# "$1"; ROOT=$2; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; EXTRA=("$@"); break ;;
    -*) usage >&2; die "unknown option $1" ;;
    *) POS+=("$1"); shift ;;
  esac
done
[ "${#POS[@]}" -eq 2 ] || { usage >&2; die 'needs a project dir and a brief or queue path'; }
PROJECT=${POS[0]}
RUN_PATH=${POS[1]}
case "$PATHWAY" in slow|fast) ;; *) die '--path must be slow or fast' ;; esac
[[ $MAX_WAIT_H =~ ^[0-9]+([.][0-9]+)?$ ]] && awk -v h="$MAX_WAIT_H" 'BEGIN { exit !(h > 0) }' ||
  die '--max-wait-h must be a positive number'
[ -d "$PROJECT" ] || die "no project folder: $PROJECT"
( cd "$PROJECT" && [ -f "$RUN_PATH" ] ) || die "no brief or queue file $RUN_PATH in $PROJECT"
LOG=$(cd "$PROJECT" && pwd)/orchestration/usage-log.jsonl
# The path goes into the prompt `/nestor:run <path>` as text, where a space would split it.
case "$RUN_PATH" in *[[:space:]]*) die 'the brief or queue path must not contain spaces' ;; esac

if [ -z "$ROOT" ]; then
  # Follow symlinks by hand (no readlink -f on older macOS).
  src=${BASH_SOURCE[0]}
  while [ -L "$src" ]; do
    link=$(readlink "$src")
    case "$link" in /*) src=$link ;; *) src=$(dirname "$src")/$link ;; esac
  done
  here=$(cd -P "$(dirname "$src")" && pwd)
  ROOT=$here/../../plugins/nestor
fi
GATE=$ROOT/scripts/usage-gate.mjs
[ -f "$GATE" ] || die "no usage gate at $GATE (set --root or NESTOR_ROOT to the nestor plugin folder)"
command -v node >/dev/null || die 'node is not on PATH'

# Epoch seconds as local time; GNU date first, then BSD date.
fmt_time() { date -d "@$1" '+%Y-%m-%d %H:%M %Z' 2>/dev/null || date -r "$1" '+%Y-%m-%d %H:%M %Z'; }
iso_utc() { date -u -d "@$1" '+%Y-%m-%dT%H:%MZ' 2>/dev/null || date -u -r "$1" '+%Y-%m-%dT%H:%MZ'; }

# A nestor-awake heartbeat under two minutes old (same rule as the gate). Checked once, before the first sleep.
awake_checked=0
check_awake() {
  [ "$awake_checked" = 1 ] && return 0
  awake_checked=1
  local file at now_ms
  file=$(node "$ROOT/scripts/config.mjs" --show 2>/dev/null | sed -n 's/^gate\.awakeFile = \(.*\) ([^()]*)$/\1/p')
  case "$file" in /*) ;; *) file=/tmp/nestor-awake.json ;; esac
  at=$(head -c 1024 "$file" 2>/dev/null | grep -o '"at": *[0-9]*' | grep -o '[0-9]*$' || true)
  now_ms=$(( $(date +%s) * 1000 ))
  if [ -n "$at" ] && [ $(( now_ms - at )) -lt 120000 ] && [ $(( at - now_ms )) -lt 120000 ]; then
    echo "nestor-next: nestor-awake heartbeat is fresh ($file): the host stays awake while this waits"
  else
    echo "nestor-next: no fresh nestor-awake heartbeat at $file; the host may sleep during the wait." \
      'Waiting anyway; the gate is read again on wake.'
  fi
}

# One usage-log line for a shell wait: <start epoch s> <end epoch s> <gate brief line>. A failed write only warns.
log_wait() {
  node -e '
    const fs = require("fs"), path = require("path");
    const [file, a, b, line] = process.argv.slice(1);
    const iso = (s) => new Date(Number(s) * 1000).toISOString();
    const m = / reason=("(?:[^"\\]|\\.)*")/.exec(line);
    let reason = null;
    try { reason = m ? JSON.parse(m[1]) : null; } catch {}
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ at: iso(b), event: "launcher-wait", start: iso(a), end: iso(b),
      waited_min: Math.round((b - a) / 60), verdict: line.split(" ")[0], reason }) + "\n");
  ' "$LOG" "$1" "$2" "$3" || echo "nestor-next: could not log the wait to $LOG" >&2
}

start_session() {
  echo "nestor-next: decision=start"
  [ "$DRY" = 1 ] && exit 0
  cd "$PROJECT"
  exec claude ${EXTRA[@]+"${EXTRA[@]}"} "/nestor:run $RUN_PATH"
}

deadline=$(( $(date +%s) + $(awk -v h="$MAX_WAIT_H" 'BEGIN { printf "%d", h * 3600 }') ))
while :; do
  code=0
  line=$(node "$GATE" --path "$PATHWAY" --action orch --lower-bound --brief) || code=$?
  echo "nestor-next: gate $line"
  case "$code" in
    0|12) start_session ;; # GO, or NO-DATA (stale but not blocking, a passed reset, no snapshot): the session reads
    10|11) ;;               # NO-START or STOP: wait for the blocking window's reset
    *) die "gate error (exit $code)" ;;
  esac
  wait_min=$(sed -n 's/.* wait=\([0-9][0-9]*\) .*/\1/p' <<<"$line")
  [ -n "$wait_min" ] || die 'gate blocks but gives no reset time'
  now=$(date +%s)
  start_at=$(( now + wait_min * 60 + MARGIN_S ))
  echo "nestor-next: decision=wait start_at=$(iso_utc "$start_at") wait_min=$(( (start_at - now + 59) / 60 ))" \
    "($(fmt_time "$start_at"))"
  if [ "$start_at" -gt "$deadline" ]; then
    die "the start is beyond --max-wait-h $MAX_WAIT_H; not waiting" 3
  fi
  check_awake
  [ "$DRY" = 1 ] && exit 0
  wait_from=$(date +%s)
  trap 'log_wait "$wait_from" "$(date +%s)" "$line"; exit 130' INT TERM
  # Sleep in short steps against the wall clock, so a host that slept wakes up on time.
  while [ "$(date +%s)" -lt "$start_at" ]; do
    left=$(( start_at - $(date +%s) ))
    [ "$left" -gt 0 ] || break
    sleep $(( left < TICK_S ? left : TICK_S ))
  done
  trap - INT TERM
  log_wait "$wait_from" "$(date +%s)" "$line"
done
