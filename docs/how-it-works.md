# How NestOr works

The rules in `plugins/nestor/rules/` are short on purpose, because every agent pays for every line it reads. This page
gives the reasons behind them and lists every default once.

The rules are split by reader, so each agent reads only its part:

| File | Read by |
|---|---|
| `core.md` | the controller and every sub-orchestrator: levels, pathways, the gate, the sub-orchestrator's wait, return words |
| `workflow.md` | the controller and every sub-orchestrator: planning, briefs, the worker rules, model choice, commands |
| `controller.md` | the controller only: sessions, its waits, keep-warm, `HANDOFF-TEXT:` |
| `replies.md` | every orchestrator that sends `SendMessage`: the controller, and a sub-orchestrator with a grunt |
| `grunt-use.md` | only an orchestrator that has a grunt |
| `reads.md` | an orchestrator that has a grunt, before a read whose result may be large (pointer in `grunt-use.md` §6) |

Workers, reviewers and the grunt read none of them: a worker gets the worker rules through its brief and the
project's `rules.md`, the grunt carries its own rules in its agent body.

## Levels

A run has three kinds of agent.

- The controller is your main session. `/nestor:run <brief>` turns it into one. It reads only the brief's header box
  (its first 20 lines) for the pathway and the grunt switch; the sub-orchestrator reads the whole brief. Given a
  queue file instead, it runs the listed briefs one after another (see "Queues" below).
- The sub-orchestrator is `nestor:nestor`, an Opus agent that runs one work package. It dispatches workers and
  reviewers, waits for them, and hands back one of five words. Before `WP-DONE` it sends the project's or the brief's
  closing steps to one Sonnet `general-purpose` agent (see `writing-briefs.md`, "Closing steps").
- Workers and reviewers do the work. Ordinary ones are normal agent types. `nestor:worker` is for a worker that
  waits on an external job for more than 5 minutes. It has only `Bash`, `Read`, `Edit`, `Write`, `Glob` and `Grep`,
  which keeps its start-up context small; a task that needs MCP tools, web access or skills goes to an ordinary agent
  type, or to the grunt for MCP reads (see below).

Which agent has which tools:

| Agent | Tools | MCP tools |
| --- | --- | --- |
| `nestor:nestor` | everything but `PowerShell`, `WebFetch`, `WebSearch`, `NotebookEdit`, `Skill` | all, for its own bookkeeping writes (one progress write per merge, small lists) |
| `nestor:worker` | `Bash`, `Read`, `Edit`, `Write`, `Glob`, `Grep` | none: an MCP write goes to an ordinary agent type, for example a Sonnet `general-purpose` worker |
| `nestor:grunt` | everything but `Agent`, `SendMessage`, `TaskStop`, `WebFetch`, `WebSearch`, `NotebookEdit`, `Skill` | only the read tools on your list (see "The grunt") |

`nestor:nestor` and `nestor:grunt` name what they must not have (`disallowedTools`) instead of what they may have: a
`tools:` list hides every MCP tool unless it names each server, and a plugin can't know your servers. If you copy an
agent into your own agents folder to change it, keep `ToolSearch` (deferred tools, MCP included, load through it) and
the MCP access in this table, or the agent's MCP steps fail.

A fourth, optional agent is `nestor:grunt`, a Haiku helper for mechanical jobs (see "The grunt" below).

Only one sub-orchestrator runs at a time (`agents.subOrchs`). With several of them, each running agents of its own, the
total is hard to keep track of. The limit is there because parallel orchestrators once used up a 5-hour window within
about an hour of fan-out, when no level was reading the usage. You can raise it, and the config script warns when you
do.

## Pathways

A brief says `Pathway: slow` or `Pathway: fast`. Slow is the default.

- Slow runs few agents at once, reviews each task (or each bundle), and keeps Opus to the places where the model
  table in `workflow.md` asks for it. An unattended run can take its time, and the 5-hour window is what runs out.
- Fast runs more workers in parallel, uses Sonnet at most, and reviews only a stitched bundle, such as a merged
  branch whose verify script already passes.

The counts for each pathway are in the defaults table. They are rules the orchestrators follow. Nothing enforces them
(see "The guard").

## Finding the scripts

Several commands below start with `node <root>/scripts/...`. `<root>` is the `installPath` of the `nestor` entry in
`<config>/plugins/installed_plugins.json`, and `<config>` is `CLAUDE_CONFIG_DIR` or `~/.claude`.

## The usage gate

`usage-gate.mjs` decides whether a spawn may start. It reads the snapshots that ctx-meter's statusline writes to
`<config>/ctx-meter/`, where `<config>` is `CLAUDE_CONFIG_DIR` or `~/.claude`. Those snapshots hold the plan's
`rate_limits` (5-hour and weekly percentages and their reset times). Nothing here costs a model turn.

The statusline runs only while an interactive session is open, so that is the only time a snapshot gets written. A
headless run (`claude -p`) writes none. Within a session, the snapshots keep refreshing only if
`statusLine.refreshInterval` is set, and `/nestor:setup` sets that key to `60` (seconds). Without it the gate can find
only old data and answers `NO-DATA`.

```
node <root>/scripts/usage-gate.mjs --path <slow|fast> --action <orch|worker|opus> [--wait] [--max-wait-min <n>] [--poll-sec <n>] [--log <file>] [--brief] [--event <e>] [--tag <tag>] [--session-id <id>]
```

`--brief` prints one short line instead of the JSON: verdict, `5h`, `7d`, `reset` (UTC, to the minute), `wait`
(minutes), `kill`, `now`, `bd=1` and `late=1` only while burn-down or the late window is on (see below), and `reason`
when the verdict is not `GO`. The JSON stays the default; the hook and scripts
use it.

`--action` is `orch` for a new sub-orchestrator or a run start, `opus` for an Opus agent, and `worker` for everything
else. The script prints one JSON line with `verdict`, `reason`, `hint`, `resets_at`, `wait_min`, `weekly_resets_at`,
`kill_workers`, `headless`, `weekly_hours_left`, `weekly_pace_pct`, `burn_down`, `late_window`, `lines` and `now`, the
time of the reading. `lines` holds the lines in use for this call (`orch`, `worker`, `opus`, `stop`, `weekly_start`,
`weekly_stop`); `weekly_pace_pct` is `weekly.stop` times the share of the week gone, a mark to compare `7d` with. They
are null, and the two flags false, when the gate is off or the arguments are bad. `resets_at` and `wait_min` belong to
the window that blocks: the weekly one on a weekly `NO-START` or `STOP`, the later of the two when both block, the
5-hour one otherwise. `weekly_resets_at` is always the weekly reset, also on `GO`. With `--log` it creates the log's
folder if it is missing, so a fresh project needs no `mkdir`. It creates one level only: a path with more missing
folders gets no log line, and the verdict is unchanged.

| Verdict | Exit code | Meaning |
|---|---|---|
| `GO` | 0 | Start. |
| `NO-START` | 10 | Usage is over the start line for this action. Don't start anything new. |
| `STOP` | 11 | Usage is over the stop line. Finish the current step and hand back `WAIT`. |
| `NO-DATA` | 12 | No usable reading. Treated as `NO-START`. |
| `TIMEOUT` | 3 | `--wait` ran out of time. |
| `ERROR` | 2 | Bad arguments. Fix the command. |

The 5-hour check starts an orchestrator only below `fiveHour.<path>.orch`, a worker only below `fiveHour.<path>.worker`,
and an Opus agent only below `fiveHour.<path>.opus`. It stops everything at or above `fiveHour.<path>.stop`. The weekly
check refuses new work packages (`--action orch`) at `weekly.start`; workers and Opus agents of a started work package
go on until `weekly.stop`, which stops every action. A whole work package costs about 3 to 5 weekly points, so the gap
between the two lines lets a started one finish. `weekly.start` is a per-user setting: raise it if NestOr gets most
of your week, keep it lower to leave room for other work. Usage only rises inside a window, so a stale weekly reading
over a line still blocks, and a 5-hour reset does not lift it. When the 5-hour reading reaches `fiveHour.killWorkers`,
`kill_workers` is true, and the rules tell the orchestrator to stop running workers and rebuild from git and their
report files.

Two lines move with the clock, because headroom left at a reset is lost:

- **Weekly burn-down.** In the last `weekly.burnDown.hours` before the weekly reset, the weekly stop line stays at
  `weekly.stop` while 24 hours or more are left and then rises in a straight line to `weekly.burnDown.stopMax` at the
  reset (for example 94.5 with 12 hours left). Burn-down is on while `7d` is at least `weekly.burnDown.minHeadroom`
  points below that stop line: then new work packages may start up to the stop line instead of `weekly.start`
  (`burn_down: true`, `bd=1`). Without the headroom no new work package starts, but the raised stop line holds, so
  work already running is not stopped. A weekly `NO-START` that burn-down will lift before the reset gives the time it
opens as `resets_at` and `wait_min` (the reason says `burn-down from <time>`), so a controller or the launcher waiting
for it wakes in time. `weekly.burnDown.enabled=false` turns all of this off.
- **5-hour late window.** At most `fiveHour.lateMin` minutes before the 5-hour reset, each start line of the pathway
  becomes `fiveHour.<path>.stop` minus `fiveHour.lateMarginPct`, if that is higher (`late_window: true`, `late=1`):
  work that runs past the reset bills the next window. The stop line and `fiveHour.killWorkers` do not move.
  `fiveHour.lateMin=0` turns it off. With the 5-hour check off there is no late window.

Both are worked out at each call from the reset times, so a `--wait` returns `GO` when either one opens, not only at
a reset. The spawn guard uses the same lines.

`NO-DATA` denies safely. The gate answers `NO-DATA` when no snapshot holds rate limits, when the newest reading is older
than `gate.freshMin`, when the 5-hour window is missing, or when the window has passed its reset. A plan without
`rate_limits` (an API key, for example) never produces a reading, so every tagged spawn would be denied. `hint` says
what to switch off in that case. A window that has passed its reset is no reading of the current window, because usage
may have been spent since, in another session or on claude.ai. The gate then answers `NO-DATA` with `needs_reading:
true` and the reason `no reading since the 5h reset`, however fresh the snapshot is. Any model turn in a session brings
a new reading within about a minute. A passed weekly reset behaves the same, with the 5-hour check on or off.

With `--wait` the script polls every `gate.pollSec` seconds until the verdict is `GO` or `gate.maxWaitMin` has passed.
If the reset passes during the wait, it exits at once with `NO-DATA`: a waiting session makes no turns, so only the next
turn can bring the new reading. Run it in the background, so the waiting costs no turns. The harness wakes the
controller when the script exits. That wake-up needs the session to stay open, for the same reason as the snapshots.

A headless session doesn't wait, by design: a `-p` run is started by a script or a scheduler, which can start it again
after the reset, and a process that waits for hours would hold the caller. This covers a sub-orchestrator's `WAIT` too:
the controller reports its `CACHE:` line as the resume point and stops. The gate counts a session as headless when
`CLAUDE_CODE_ENTRYPOINT` starts with `sdk-`: `claude -p` reports `sdk-cli`, and Agent SDK hosts report `sdk-*` too.
Every other entrypoint, the interactive CLI included, counts as interactive and waits as usual. In a headless session
`--wait` prints the verdict at once with `headless: true` and `wait_skipped: "headless"`, and the controller writes its
resume point, reports the verdict and stops. A foreground wait would hang the caller, and a headless run writes no
snapshots of its own. Set `NESTOR_HEADLESS_WAIT=1` to keep the wait; the gate then prints `headless: false`. An
interactive host built on the Agent SDK needs this too: the detection knows only the entrypoint, so such a host counts
as headless. That is a known limit, not a bug.

### Host sleep during a wait

A host that sleeps during a wait defeats keep-warm and stalls running workers, and the wait overruns its
`--max-wait-min` by the sleep time. Two fields on every `--wait` result show what happened:

- `slept_min`: minutes the host slept during the wait (`slept=<n>` on the `--brief` line, only when above 0). On
  Linux and macOS the monotonic clock stops during suspend and the wall clock does not, so their drift is the sleep.
  On Windows the monotonic clock may count sleep, so the gate sums the polls that overran their planned delay by more
  than a minute. `--max-wait-min` still measures wall-clock time.
- `inhibit`: whether the host was kept awake. `ok`: the gate held a sleep lock for the wait (`systemd-inhibit` on
  Linux, `caffeinate -i -w` on macOS, `SetThreadExecutionState` through a hidden `powershell.exe` on Windows). The
  lock's child process watches the gate's pid, so it ends with the gate on every exit path, `kill -9` included.
  `external`: an outside no-sleep tool (`nestor-awake`) writes a fresh heartbeat to `gate.awakeFile` (under two
  minutes old), so the gate starts no lock of its own. `unavailable`: no lock could be taken, for example in a
  bubblewrap sandbox, where `systemd-inhibit` cannot reach the system bus. `off`: `gate.inhibitSleep` is false, the
  run is headless, or the check was an `ERROR`.

The heartbeat file is read as untrusted input: an absolute path, at most 1 KB, a JSON object with the number `at`
(epoch milliseconds); anything else counts as no heartbeat. Freshness alone decides: the tool's `pid` is in the file
for people, but a sandbox has its own PID namespace and never sees it. The tool rewrites the file every 30 s and
removes it on exit. On `inhibit=unavailable` the controller tells
you once that the host may sleep; the README section "Keeping the host awake" lists what still works.

## The 5-hour off switch

Some plans have no 5-hour limit. Two switches cover the cases:

- `gate.fiveHour.enabled` set to `false` skips every 5-hour check. Freshness, `resets_at` and `wait_min` then come
  from the weekly reading, and the weekly limits still apply. The preset "No 5h limit (Ultra)" sets exactly this and
  replaces the rest of the file, so earlier changes are lost.
- `gate.enabled` set to `false` turns the whole gate off. The verdict is always `GO`.

If neither window appears in the snapshots, the gate answers `NO-DATA` and points at `gate.enabled`.

## The guard

`spawn-guard.mjs` is a hook on every `Agent` and `Task` call. It looks only at spawns whose prompt contains
`NESTOR-RUN:` or `NESTOR-TAG:`. Anything else passes at once, untouched and unlogged, so normal work is not affected.

For a tagged spawn it reads the pathway from the `PATHWAY:` line (slow if there is none) and picks the action: `orch` if
the prompt has `NESTOR-TAG:` or the type is `nestor:nestor`; `opus` if the spawn asks for an Opus model, or names no
model at all (the agent then inherits the orchestrator's Opus), except `nestor:worker` and `nestor:grunt`, which bring
their own smaller model; otherwise `worker`. A missing tag or model thus gates at the stricter limit. It runs the gate.
Any verdict but `GO` becomes a denial with the reason and hint attached. A denial is final: the rules forbid stripping
the tag or finding another way to spawn.

Two limits to know:

- It fails open on its own errors. If the guard crashes or gets garbled input, the spawn goes through. A broken
  guard must not block normal work. An unreadable or invalid config is not such an error: the config falls back to
  defaults, the reason says so, and the gate still runs.
- It enforces the gate only. Agent counts, context caps and every other rule are kept by the orchestrators
  themselves. `SendMessage` also bypasses the hook, so the rules require a foreground gate check before resuming
  an agent.

Setting `NESTOR_GUARD_LOG` to a file name makes the guard append one line per tagged spawn (time, agent type, action,
verdict, the first lines of the prompt). It is off by default. The guard creates the log's folder if it is missing.

## What the run skill pre-approves

`/nestor:run` pre-approves six scripts, `config.mjs --print` (reading only: every agent of the run inherits the grants,
so none may change the config without a prompt), `usage-gate.mjs`, `ctx.mjs`, `tick.mjs`, `wait.mjs` (the grunt's wait)
and `cost.mjs` (reading only), each by its exact path, and a read of `${CLAUDE_PLUGIN_ROOT}/rules/*`, the plugin's own
rules files and nothing else. The read grant is what lets the controller and the NestOr agent open their rules files
without a prompt on a fresh install. Claude Code applies a skill's `allowed-tools` to the agents the skill spawns, so
one entry covers both. The grants hold in the skill's own turn and for agents started in it while they keep running; a
later controller turn or a resumed agent may be denied. There is no bare `Read`, no bare `Bash` and no wildcard that
leaves the plugin folder.

It also allows `Edit` and `Write` on three names in `./orchestration/`, inside the folder where the run starts:
`HANDOFF-*.md`, `STATUS.md` and `rules.md`. Those hold the handoffs, the status file and the run's shared rules. For
a queue it allows `Edit`, not `Write`, on `QUEUE*.md` there: the controller ticks entries but never creates a queue.
No other file is pre-approved, `CLAUDE.md` included. The gate writes its own log, `orchestration/usage-log.jsonl`.

Everything else needs your own allow rules. NestOr's own steps are single plain commands, its scripts, `git` or
`sleep <n>`, with no `&&`, pipes, `cd` or `mkdir`. The scripts are already pre-approved by exact path, so you need
`Bash(sleep:*)` and the git subcommands your briefs use. `Bash(node:*)` is not needed in an interactive run, and it
lets an agent run any code. Three limits: the grants hold for the skill's turn and the agents it starts, so a later
turn of a `-p` run or a resumed agent may be denied (give a `-p` run the script rules with `--allowedTools`); the
grunt's `bg.mjs` runs any command and is not pre-approved; and the grants are proven on Linux and Windows, while a
plugin root with a space or a `)` fails safe (a prompt per call) by reasoning, not by test. The commands a brief asks
for (your tests, your build) and edits to project files outside `orchestration/` depend on your settings. A headless
run (`claude -p`) denies anything that isn't allowed, and the agents stop.

The file grants are an honour system. Every agent of a run may write `rules.md` and every handoff, not only its own,
and a grant like `Edit(./orchestration/STATUS.md)` also matches a folder of that name with everything in it, a nested
`CLAUDE.md` included. The rules tell each agent which files are its own; nothing enforces it.

## The tick

Each tool call of an orchestrator re-reads its whole context, so the rules ask for one call per event, not one per
script. After every worker report and every merge, `tick.mjs` runs the gate (same code, same `--log`, same exit
codes) and the context check, and prints one line:

```
node <root>/scripts/tick.mjs --path <slow|fast> --action <orch|worker|opus> [--tag <tag> | --session-id <id>] [--log <file>] [--json] [--event <e>]
GO 5h=37 7d=17 reset=2026-11-13T11:40Z wait=212 ctx=87k turns=41 kill=0 now=2026-11-13T08:28Z
```

A verdict other than `GO` adds `reason="..."`, and `wreset=<weekly reset>` right after `reset=` when the two differ (for
example a 5-hour `NO-START`); a `GO` line leaves it out to stay short. `NO-DATA` adds `needs_reading=1` when the window
has reset and no reading exists yet, and a headless session adds `headless=1`. `bd=1` and `late=1` follow `now=` while
burn-down or the late window is on; a queue takes `(filler)` entries only on `bd=1`. If the context check fails
(ctx-meter missing, no transcript found), the line says `ctx=?`; the verdict and the exit code do not change. `--json`
prints `{"gate": ..., "ctx": ...}` with the full objects. The sub-orchestrator passes `--tag`, the controller
`--session-id`.

Before a spawn no extra gate call is needed while the latest tick is `GO`, younger than `gate.freshMin` and nothing was
dispatched since: the spawn guard hook gates the spawn anyway. The check before a `RESUME` by `SendMessage` is still
made, because the hook does not see that message. A sub-orchestrator's `CACHE:` line takes `now` and `reset` from its
last tick.

### The usage log and `calibrate.mjs`

Every gate and tick call with `--log` appends its result to `orchestration/usage-log.jsonl`. With `--event` the line
also says why it was read (`spawn:<agent type>`, `report:<agent type>`, `merge`, `wait`, `resume`, `tick`), and it
carries the caller's `tag` and `session` (`--session-id`, else `CLAUDE_CODE_SESSION_ID`). None of this changes the
verdict or what the script prints.

After a run, the user can measure what it cost:

```
node <root>/scripts/calibrate.mjs --log orchestration/usage-log.jsonl [--session-id <id>] [--transcripts <dir>] [--price-weights] [--out <file> | --no-write]
```

It reads the log and the transcripts of the run's sessions (main transcript and every sub-agent) and prints one JSON
object, also written to `<config>/nestor/calibration.json`:

- `agents`: per agent type and model, start-up tokens (median, max), the share of the start-up served from cache,
  growth per turn, turns, and weighted token-equivalents (input 1, cache write 1.25 for 5 min and 2 for 1 h, output 5,
  the API price ratios; cache read fitted, see `weights`).
- `weights`: the cache-read weight is fitted from the data. A second least-squares fit through the origin has two
  columns, cache-read Mtok and the rest (input, cache write and output at price ratios); the read weight is
  `k_read / k_rest`, its standard error from the fit's covariance. It is used only when the columns are not collinear
  (`gram_det` at least 0.02), both coefficients are above zero and the error is below 50 % of the value; then
  `weights.fitted` is true, `cache_read_se` and `cache_read_price` (0.1) are added, and every figure in this list uses
  the fitted weight. Otherwise the price ratio 0.1 stays and a note says why. `read_weight_fit` holds the fit's
  numbers. Input, cache write and output cannot be told apart in the data, so they keep their price ratios.
  `--price-weights` skips the fit (all price ratios, for comparison).
- `pct_per_mtok`: how many percent of the 5h window one million weighted token-equivalents cost, fitted by least
  squares over intervals between log readings inside one window. Readings are whole percents, so an interval spans at
  least 3 points. An interval is dropped when another session's statusline snapshot was updated inside it, or when the
  run spent nothing in it. `residual_pct` is the fit's RMS error.
- `pct_per_mtok_by_model`: the same fit with one coefficient per model family (`opus`, `sonnet`, `haiku`), with
  their standard errors in `pct_per_mtok_se`. A family gets its own coefficient only when it has tokens in at least
  30 used intervals; tokens of the other families share one free rest coefficient (not reported), so they cannot bias
  the fitted ones. A coefficient at or below zero is left null with a note. When the shares are nearly the same in
  every interval, the columns are collinear and nothing is fitted (a note says so). `model_fit` lists the intervals
  per family, the rest's share of the tokens, the fit's residual and the collinearity measure (`gram_det`, 1 for
  independent columns, below 0.02 counts as collinear). `pct_per_mtok` itself is unchanged.
- `burn_pct`: percent of the window per finished sub-orchestrator, worker, Opus agent and grunt (median, p90), each
  agent at its own family's coefficient when that is fitted, else at the blended one.

The agent type comes from the sub-agent's `meta.json`, or, without it, from the tag line of its first message. A
sandbox that cannot read `~/.claude/projects` can pass a usage-only mirror of the transcripts as `--transcripts`;
messages without a timestamp count for the agent figures but not for the fit. Nothing in a run reads the calibration
yet: it is the measurement a later dynamic gate will build on.

### The cost line: `cost.mjs`

At a work package's end the controller puts one line into its `WP-DONE` status line:

```
node <root>/scripts/cost.mjs --log orchestration/usage-log.jsonl (--tag <project>-<wp> | --session-id <id>) [--json]
cost 5h=29 7d=4 wall=31m wait=0m idle=0m agents=7 (gp 6, nestor 1) usd=8.2
```

It reads the usage log only, plus the session's ctx-meter snapshot for the cost. `--tag <project>-<wp>` takes every
sub-orchestrator of the package (`-n1`, `-n2`, ...) across sessions; the controller's own untagged rows go to the
package by order: report, merge and tick rows to the one before, spawn, wait and resume rows to the one after.
`--session-id` takes one whole controller session.

- `5h` and `7d`: the sum of rises between fresh readings inside one window. A new window counts from its first
  reading, so use between a reset and that reading is not seen. The readings are account-wide: other use in the same
  minutes counts too.
- `wall`: first to last row per session, summed. `wait`: minutes the gate waited (`wait` and `keepwarm` rows).
- `idle`: gate-wait time as intervals: from a `NO-START`, `STOP`, `TIMEOUT` or `NO-DATA` on a `wait`, `keepwarm` or
  `spawn:*` row to the next `GO` of the same session, or to the session's last row if none came (the session ended
  at a closed gate). A `NO-START` on a report row opens none: workers still run. `--json` splits it by 5-hour window
  (`idle_by_window`); minutes after a reset and before the next window's first reading have `resets_at: null`.
- `agents`: per type, spawn rows or report rows, whichever is more (a resumed sub-orchestrator reports twice).
- `usd`: `cost.total_cost_usd` from the statusline snapshot, Claude Code's API-price estimate. It covers the
  sub-agents too: priced from the transcripts, two benchmark sessions matched it within 0.5 %. A session that ran
  other packages too (a queue) cannot be split and prints `usd=?`, as does a missing snapshot.
- `nostart=` and `stop=` appear when the gate said so at least once. `--json` adds the per-type spawn and report
  counts and the yield: `usd_per_7d` (USD per weekly point) and `ratio_5h_7d`.

`cost.mjs --windows --log orchestration/usage-log.jsonl [--json]` reads the whole log instead and prints one row per
5-hour window, known from its readings as the five hours before its `resets_at`:

```
window 2026-11-21T21:30Z peak=59 merged=1 wait=134m
nowin peak=? merged=0 wait=40m
total windows=24 merged=14 wait=666m (6 waits) launcher=0m nowin=40m keepwarm=0 cold_resumes=4 cold_ends=7
```

- `peak`: the highest fresh 5-hour reading. `merged`: work packages whose last `merge` row lies in the window.
- `wait`: the `idle` intervals' minutes inside the window; `launcher`: the shell waits of `nestor-next`
  (`launcher-wait` rows). Minutes in no known window go to the `nowin` row: mostly the time between a reset and
  the gate's next reading.
- `keepwarm`: keep-warm chunks that ended without `GO`, one `KEEPWARM` turn each (or a cold turn past the limit).
  `cold_resumes`: first rows of a sub-orchestrator `-n2` or later. `cold_ends`: sessions whose last row is not `GO`.

## Context caps

Every agent's context is re-read on every turn, so the caps keep it short. The tick carries the reading; `ctx.mjs` alone
is for a caller with no gate (the grunt). It reports an agent's context size by running ctx-meter's `ctx-check`:

```
node <root>/scripts/ctx.mjs --tag "<tag>"
```

That form reads a subagent. The controller has no tag, so it passes `--session-id "${CLAUDE_SESSION_ID}"` instead,
which makes `ctx-check` read the main transcript.

It finds `ctx-check` through `installed_plugins.json` first (`installPath`), then in the plugin cache, taking the
highest version folder that holds the file. `--where` prints where it was found. If ctx-meter is missing it prints a
JSON error with a hint and exits with code 20.

A sub-orchestrator finishes its step and hands back `ROTATE` at `context.subOrchSoftK`, and does so at once at
`context.subOrchHardK`. The controller writes a resume point and ends its session at `context.controllerK`. A worker
stops at `worker.stopTurns` turns and writes a handoff file.

## Queues

`/nestor:run <queue file>` runs a list of briefs in one controller session. The controller tells a queue from a brief
by its first line, `# NestOr queue`, read with the same 20-line read it uses for a brief's header box, so no shell
call is needed. Only then does it read `rules/queue.md`; a single-brief run never loads that file, so its start-up
reading stays as it was.

For each unticked entry it reads the header box, gates, spawns a fresh sub-orchestrator and handles the return words
as in a single run. On `WP-DONE` it ticks the entry and adds a status line. A gate that says no between two entries is
the ordinary wait, so the queue crosses window resets by itself. Every other outcome stops the queue with a resume
point; nothing is skipped.

The controller's context grows with each brief, and a session can't clear itself. Before each entry after the first,
at or above `context.controllerK` (or with no reading), it writes the resume point and ends; `/nestor:run <queue>` in a
fresh session goes on at the first unticked entry. Two habits keep the growth down: the header-only read of each
brief, and reading only the end of `STATUS.md` before appending to it. In the benchmark runs the controller started
near 50k (system prompt and tools) and reached 64k to 95k by its first spawn. A brief added about 15k when it ran
straight through and 30k to 50k when it waited on the gate. At the default cap of 150k that is two briefs per
session if every one waits, five if none does. Format, branches and the stop rule for authors are in
`writing-briefs.md`, "Queuing briefs".

## The cache window

A subagent's prompt cache lasts 5 minutes by default. The NestOr agent types ask for 1 hour, which is why a
sub-orchestrator can sit through a long worker run without paying to re-read its context. (In usage overage the 1-hour
cache is ignored, and the rules treat the cache as cold.) Never set the global cache lifetime settings
`subagentPromptCacheTtl` or `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`: either one overrides the agent's own setting and
gives every agent the same lifetime.

When the gate refuses and the wait is short, a resumed sub-orchestrator is cheaper than a new one. A new one has to
re-read the brief, the handoff and the repository state. A resumed one only has to read the handoff, but only while
its cache is still warm. So a sub-orchestrator that hands back `WAIT` ends its reply with:

```
CACHE: warm-until=<ISO time> reset=<ISO time> wait_min=<n>
```

`warm-until` is the time of its last request plus `cache.warmWindowMin`, which stays below the full hour to leave a
margin for the gate's refresh and the resume turn. If the reset comes before `warm-until`, the controller waits and
resumes the same agent with a `RESUME:` message. Otherwise it waits and spawns a fresh one from the handoff. The line
says `warm-until=none` when the context is already at or past the soft cap, when the agent wasn't spawned as
`nestor:nestor`, in overage, or on a weekly `STOP`.

### Three wait states

The figures below use the API price ratios: a cache read costs about a tenth of an uncached input token, a cache
write 1.25 to 2 times as much.

- **Warm resume.** The reset comes before `warm-until`, so the controller waits in the background and resumes the same
  sub-orchestrator with `RESUME:`. The resume turn reads the context from cache at about a tenth of its size, which is
  the cheapest way back to work.
- **Keep-warm.** The reset lies after `warm-until`, `cache.keepWarm` is on and the wait is at most
  `cache.keepWarmMaxMin`. The controller waits in chunks of `cache.warmWindowMin` and after each sends `KEEPWARM <n>`,
  which the sub-orchestrator answers with `OK` and nothing else. Each such turn costs about a tenth of its context and
  renews the 1-hour cache, so a four-hour wait costs the sub-orchestrator about 0.4 of its context against 1.25 or more
  for a restart; the controller adds two small turns of its own per chunk. The turn runs above the stop line by design,
  so the rules allow it only while 5-hour usage is at least five points below `fiveHour.killWorkers` and never on a
  weekly stop; `SendMessage` passes the spawn guard, so nothing else enforces this.
  Each chunk is logged as `--event keepwarm`, so `cost.mjs --windows` counts the blips.
  The keep-warm turn is a fixed, minimal blip: `KEEPWARM <n>` in, the single word `OK` out, no tool call, no tick;
  the controller's own blip is the next chunk call alone. The context comes from cache, so at the fitted cache-read
  weight (about 0.02, `calibrate.mjs`) a blip on a 60k context costs about 0.01 to 0.02 5-hour points, while a cold
  start of controller and sub-orchestrator reads about 80k tokens fresh. The four-hour cap covers a gate wait that
  starts after the first hour of a 5-hour window, so a run or queue that closes mid-window stays warm until the reset
  instead of ending the session.
- **Cold restart.** Anything else (keep-warm off, a longer wait, `warm-until=none`, a failed limit, or a headless
  run). A fresh sub-orchestrator writes its whole start-up block at the write rate and re-reads brief, handoff and
  repository, so it costs well over its context size; it is still right when the wait is long or the old context is
  already large.

The controller's own wait before a spawn has the same three outcomes. Without keep-warm it may still wait cold, but
only while its context, `ctx` on the latest tick line, is at most `context.coldResumeK`. Above that, or when `ctx` is
unknown, it writes the resume point into the status file, tells you the reset time and ends the session: resuming a
large cold context rewrites all of it at twice the input rate after a 1-hour cache, while a fresh session reads only
the status file.

Keep-warm ships on. Whether it pays on your plan depends on what one keep-warm turn and one fresh start really cost
there, which has not been measured yet; turn it off with `/nestor:config` (group `cache`) to always go cold.

### The reply timer

A `SendMessage` in flight is not pending, so an orchestrator that waits for a reply keeps a background `sleep` of
`gate.timerMin` minutes running. Nothing is checked when it fires; it only keeps the session from ending with nothing
pending. At 50 minutes it fires inside the 1-hour cache and renews it, and a 2-hour wait costs at most three controller
turns (it cost twelve at the old 10 minutes). A fired timer with no reply is answered with the next timer call alone.
A sub-orchestrator needs no timer for the workers it waits on: a running background agent is itself pending and
notifies when it ends.

## The grunt

The grunt is a Haiku agent that stays idle in the background and takes one mechanical task at a time by
`SendMessage`: chains of checks and tests, file lists, diffs, scripts with long output. It makes no decisions.
Briefing it and reading its reply costs the caller two turns, so a single call with short output is quicker to do
yourself.

It is optional. `grunt.controller` and `grunt.subOrch` are both on by default: with one reply channel (0.2.1) a task
costs the caller one short hand-back, which a chain of checks or tests easily pays back.
A brief that says `Grunt: off` turns it off for that run, whatever the config says. Results so far come from one
person's runs, so NestOr makes no claim about what the grunt does for your usage. If you want data of your own, keep
a log and summarise it.

The grunt has one reply channel: its hand-back (end-of-turn text). Claude Code delivers it to the agent that spawned
the grunt, so the controller's grunt reaches the main session and a sub-orchestrator's grunt reaches that
sub-orchestrator, once. The grunt has no `SendMessage` tool. Up to 0.2.0 a sub-orchestrator asked for `REPLY: message`
(a `SendMessage` reply, then `TASK <id>: sent`); the hand-back carried the report as well, so it arrived twice.

Since the hand-back is the only channel, an interim note ("in progress", "waiting for the job") would use it up: the
harness accepts one hand-back per task message and refuses the real report later. `reply-filter.mjs`, a hook on
`SubagentHandback` that acts only for `nestor:grunt`, therefore lets through only `READY` or a report that starts with
`TASK <id>: DONE|FAILED|BOUNCED` and has the `GRUNT: tool_uses=… ctx=…` line. Anything else is denied: the caller never
sees it, and the grunt is told to finish the task and reply in that shape. A denial costs one grunt turn and no turn of
the caller. After two denials in the same task the next message passes, so the filter cannot hold a run up. It fails
open on its own errors, and `NESTOR_FILTER_LOG=<file>` writes one line per decision. A grunt that ends its turn with
plain text instead of a `SubagentHandback` call is not filtered; the grunt's rules ask for the call.

A grunt waits for a long job inside its turn. It starts the job in the background through `bg.mjs --done <file> --
<command>`, which writes `EXIT <code>` to `<file>` when the job ends, and waits with `wait.mjs --max 540 --file <file>`,
which returns as soon as the file appears. The done file is needed because sandboxed Bash calls do not share a process
list: a later call cannot see whether a background job still runs. Without it the grunt sat out the full last wait (up
to 9 minutes, live check 3 on 0.2.3). Claude Code blocks a foreground `sleep` in agents; `wait.mjs` is a plain `node`
wait and is pre-approved by `/nestor:run`. `bg.mjs` is not: it runs any command, so the permission check still sees
the wrapped command.

The grunt can also do large reads from an MCP server: it calls the tool, `extract.mjs` pulls each query out of the
result in the grunt's own transcript into a new private file under `nestor/reads` in your Claude config folder, and the
caller reads only that file, so a dump of 100k characters stays out of the expensive contexts (`reads.md` says when).
It may call only the MCP tools on your read list, `nestor/grunt-mcp-read.txt` in your Claude config folder: one tool
name per line, `#` starts a comment, `*` matches any run of characters but stays within one `__`-separated part
(`mcp__<server>__<tool>`), and a name with three or more underscores in a row matches only an exact entry. For example:

```
# project reads for the grunt
mcp__docs__get_page
mcp__docs__list_*
```

`mcp-guard.mjs`, a hook on `mcp__.*` that acts only for `nestor:grunt`, denies every other MCP call. With no file, or
an empty one, the grunt has no MCP tool at all; that is the default. The hook fails closed: if the list can't be read,
the call is denied. List read tools only. The grunt runs on Haiku, which can corrupt data it retypes (one run turned
"M365" into "M3"), so writes stay with a stronger agent. Mind `*`: `mcp__docs__*` lets through that server's write
tools too.

`git-guard.mjs`, a hook on `Bash` for every agent and the main session, denies blanket staging: `git add` or `git stage`
with `-A`, `--all`, `-u`, `--update`, `-f`, `--force` or `--no-ignore-removal`, or with a whole-tree pathspec (`.`,
`./`, `*`, `:/`, `:(top)`), and `git commit -a` or `--all`. Such a command can commit secrets or stray files to a remote
repo. It looks through `git -C <dir>` and the other global options, `VAR=value` prefixes and every part of a compound
command. Staging by name passes. The denial tells the agent to stage its own files by name. The hook fails open: input
it can't read gets no decision, and the normal permission flow applies.

Every task starts and ends with a git guard: the grunt reports the branch and HEAD it saw first and last, so a task
that switched branches shows up as failed. A grunt is rotated when its context passes `grunt.rotateK`, and replaced
instead of woken when it has been idle longer than `grunt.coldIdleMin` with a context above `grunt.coldCtxK`.

### The optional log and `grunt-eval.mjs`

Nothing in NestOr writes or requires a grunt log. If you want one, append one JSON line per task or rotation. A task
line uses these fields, all optional except `outcome`:

```
{"caller": "<tag>", "grunt": "<agent id>", "kind": "<kind of task>", "outcome": "done|failed|bounced", "redo": false,
 "caller_ctx_k": 80, "caller_turns_saved_est": 2, "output_kept_out_k": 6, "caller_turns_spent": 2,
 "grunt_tokens": 12000, "grunt_tool_uses": 4, "grunt_ctx_k": 15}
```

A rotation line has `"kind": "rotate"` and a `grunt` field. Then:

```
node <root>/scripts/grunt-eval.mjs --log <file> [--caller <tag>] [--ratio 5] [--persist-turns 5]
```

`--ratio` is the price of a caller-model token against a Haiku token, so check the current price list.
`--persist-turns` is how many later caller turns would have re-read output that stayed out of its context. The
figures are estimates written by the agent that kept the log, and the script only does the arithmetic.

## Why contexts are kept short

A model call re-reads the whole context, so what a run uses is roughly the number of turns times the context size at
each turn. A context that grows with every turn makes each later turn dearer, so a task that runs twice as long costs
well over twice as much. A new agent has its own cost as well: it starts with a fixed block of rules, brief and tool
list before it has done anything.

Work is therefore cut into tasks small enough that no agent's context gets big. An agent that has grown is replaced
instead of kept going, because a fresh agent re-reads only its start-up block each turn, while the old one re-reads
everything it has grown to. That only works if nothing important lives in the chat history, so agents hand over through
files: the brief, a handoff, a status file.

The same reasoning prefers `/clear` to `/compact`. Compaction has to read the entire conversation to summarise it, and
clearing costs nothing. When you need continuity, write the resume point down first, then clear.

The cache changes the sums for an agent that sits idle. After more than an hour the cache has expired, and the next
message pays to write the whole context again. Resuming a large context that went cold is then worse than starting a
fresh agent from a handoff, while a small or still warm one is fine (see "The cache window").

Output tokens cost more than input tokens, so reports go to files and replies stay short. Parallel agents finish
sooner on the clock, but each still re-reads its own context on every turn, so they do not use less, and they raise the
5-hour peak. Standing instructions are read by every agent on every turn, so they are kept short, and task detail
lives in briefs and skills that load only when needed.

## The config file

All numbers and switches live in one file, `<config>/nestor/config.json`. It holds only what differs from the
defaults, so a new default reaches you unless you overrode it. Change it with `/nestor:config`. It takes one optional
word: `show`, `standard`, `ultra` or `reset`. The word must match exactly (trimmed, in lower case). `standard`, `ultra`
and `reset` ask first when the file holds values you set, or when `--show` prints a warning or an error. Any other word
is refused with this list, and the normal questions follow. Or use the script:

```
node <root>/scripts/config.mjs                      # asks, group by group (needs a terminal)
node <root>/scripts/config.mjs --preset standard|ultra|custom
node <root>/scripts/config.mjs --set <key>=<value>  # repeatable; true/false/on/off or whole numbers
node <root>/scripts/config.mjs --reset [<key>]
node <root>/scripts/config.mjs --show               # every key, its value, where it comes from
node <root>/scripts/config.mjs --print              # every key, as one compact block
node <root>/scripts/config.mjs --print --role <r>   # the block for controller, suborch or worker; grunt gets none
```

The script checks before it writes, and writes nothing if a check fails (exit code 2). Percentages must be whole numbers
from 1 to 100, other numbers whole and at least 1. Three keys have their own range: `fiveHour.lateMin` 0 to 300,
`weekly.burnDown.hours` 24 to 168, `weekly.burnDown.stopMax` at most 98 and, with burn-down on, at least
`weekly.stop`. Per pathway, the
`orch`, `worker` and `opus` start lines must be below `stop`, and `stop` below `fiveHour.killWorkers`. `weekly.start`
must be below `weekly.stop`, and `context.subOrchSoftK` below `context.subOrchHardK`, `grunt.coldCtxK` below
`grunt.rotateK`, and `gate.timerMin` below 60, so the timer fires inside the 1-hour cache. It warns, without refusing,
when `agents.subOrchs` or an `agents.<path>.opus` value is above 1, when `gate.timerMin` is above `cache.warmWindowMin`,
and when `cache.keepWarm` is on with `cache.keepWarmMaxMin` at or below `cache.warmWindowMin` (keep-warm would never
apply).

If a file on disk is unreadable or breaks these checks anyway, NestOr never opens the gate because of it. Each bad key
falls back to its default, and the gate's reason says so.

At run start the controller runs `--print --role controller` for itself, `--print --role suborch` for its
sub-orchestrators and `--print --role worker` once. Each role's block leaves out the keys that role's rules never name.
The worker role is one line, `NESTOR-CONFIG worker.stopTurns=<n>`: the controller puts it under the `suborch` block,
and a sub-orchestrator copies it into every worker and reviewer prompt. A grunt prompt carries no config, and
`--role grunt` prints nothing. So every agent gets its numbers from one place, and the rules themselves only name the
keys. `--print` without `--role` prints every key.

## Defaults

This is the only place the numbers are listed. Percentages are of the plan window, `K` values are thousands of tokens
of context, and `Min` values are minutes.

| Key | Default | Meaning |
|---|---|---|
| `gate.enabled` | `true` | Turns the whole gate on. When off, every verdict is `GO`. |
| `gate.fiveHour.enabled` | `true` | Applies the 5-hour checks. Turn off for a plan with no 5-hour limit. |
| `gate.freshMin` | `10` | Oldest snapshot, in minutes, that still counts as current. |
| `gate.maxWaitMin` | `600` | Longest `--wait` before `TIMEOUT`. |
| `gate.pollSec` | `120` | Seconds between checks while waiting. |
| `gate.shortWaitMin` | `20` | A sub-orchestrator waits in place only if the wait is at most this long. |
| `gate.shortWaitChunkMin` | `9` | Length of each in-place wait, in minutes. |
| `gate.shortWaitTries` | `2` | How many in-place waits before handing back `WAIT`. |
| `gate.timerMin` | `50` | Length of the background timer an orchestrator keeps while it waits for a reply. Below 60. |
| `gate.inhibitSleep` | `true` | While `--wait` runs, the gate tries to keep the host awake (`systemd-inhibit`, `caffeinate` or `SetThreadExecutionState`). Turn off on a box that never sleeps. |
| `gate.awakeFile` | `/tmp/nestor-awake.json` | Heartbeat file of an external no-sleep tool. While it is fresh, the gate starts no inhibitor of its own (`inhibit=external`). Absolute path. |
| `fiveHour.slow.orch` | `50` | Slow pathway: no new orchestrator at or above this 5-hour percentage. |
| `fiveHour.slow.worker` | `65` | Slow pathway: no new worker at or above this. |
| `fiveHour.slow.opus` | `55` | Slow pathway: no new Opus agent at or above this. |
| `fiveHour.slow.stop` | `80` | Slow pathway: stop at or above this. |
| `fiveHour.fast.orch` | `40` | Fast pathway: no new orchestrator at or above this. |
| `fiveHour.fast.worker` | `55` | Fast pathway: no new worker at or above this. |
| `fiveHour.fast.opus` | `45` | Fast pathway: no new Opus agent at or above this. |
| `fiveHour.fast.stop` | `70` | Fast pathway: stop at or above this. |
| `fiveHour.killWorkers` | `95` | At or above this, running workers are stopped. |
| `fiveHour.lateMin` | `40` | Minutes before the 5-hour reset in which the start lines rise (the late window). `0` turns it off. |
| `fiveHour.lateMarginPct` | `10` | In the late window each start line is the stop line minus this, if that is higher. |
| `weekly.start` | `85` | No new work package at or above this weekly percentage; started ones go on. |
| `weekly.stop` | `92` | Every action stops at or above this weekly percentage; with burn-down on it rises over the last 24 hours. |
| `weekly.burnDown.enabled` | `true` | Weekly burn-down: near the weekly reset, unused headroom may be spent. |
| `weekly.burnDown.hours` | `36` | Burn-down acts only in this many hours before the weekly reset. At least 24. |
| `weekly.burnDown.minHeadroom` | `5` | New work packages start in burn-down only with this many points left below the stop line. |
| `weekly.burnDown.stopMax` | `97` | The weekly stop line rises to this at the reset, over the last 24 hours. At most 98; with burn-down on, at least `weekly.stop`. |
| `context.subOrchSoftK` | `130` | A sub-orchestrator finishes its step and rotates at this context size. |
| `context.subOrchHardK` | `150` | A sub-orchestrator rotates at once at this size. |
| `context.controllerK` | `150` | The controller writes a resume point and ends its session at this size. |
| `context.coldResumeK` | `60` | Largest controller context that may be resumed cold after a gate wait; above it the controller writes a resume point and ends its session. |
| `cache.warmWindowMin` | `50` | Minutes after its last request that a sub-orchestrator counts as warm. |
| `cache.keepWarm` | `true` | Keeps a waiting sub-orchestrator (and the controller) warm with one tiny turn per window instead of letting it go cold. Turn off with `/nestor:config`, group `cache`. |
| `cache.keepWarmMaxMin` | `240` | Longest usage wait that keep-warm covers; longer waits go cold. |
| `agents.slow.workers` | `2` | Slow pathway: parallel workers at most. |
| `agents.slow.reviewers` | `1` | Slow pathway: reviewers at a time at most. |
| `agents.slow.opus` | `1` | Slow pathway: Opus agents below the sub-orchestrator at most. |
| `agents.slow.opusSlots` | `2` | Slow pathway: worker slots one Opus worker takes. |
| `agents.fast.workers` | `4` | Fast pathway: parallel workers at most. |
| `agents.fast.reviewers` | `1` | Fast pathway: reviewers at a time at most. |
| `agents.fast.opus` | `1` | Fast pathway: Opus agents below the sub-orchestrator at most. |
| `agents.fast.opusSlots` | `2` | Fast pathway: worker slots one Opus worker takes. |
| `agents.subOrchs` | `1` | Sub-orchestrators at a time at most. |
| `grunt.controller` | `true` | The controller keeps a grunt. |
| `grunt.subOrch` | `true` | Each sub-orchestrator keeps a grunt. |
| `grunt.rotateK` | `60` | A grunt is replaced at this context size. A grunt keeps no state worth keeping, so it rotates early. |
| `grunt.coldIdleMin` | `50` | Idle minutes after which a grunt's cache counts as cold. |
| `grunt.coldCtxK` | `40` | A cold grunt above this context size is replaced, not woken. Below `grunt.rotateK`. |
| `grunt.readLowCtxK` | `60` | Context size (k) below which an orchestrator sends a read to the grunt only above `grunt.readLowChars`. Below `grunt.readHighCtxK`. |
| `grunt.readHighCtxK` | `100` | Context size (k) above which only the very largest reads go to the grunt. |
| `grunt.readLowChars` | `4000` | Result size (characters) that sends a read to the grunt below `grunt.readLowCtxK`. Below `grunt.readMidChars`. |
| `grunt.readMidChars` | `10000` | Result size (characters) that sends a read to the grunt between the two context sizes. |
| `worker.stopTurns` | `60` | A worker stops with a handoff after this many turns. |
| `worker.longWaitMin` | `45` | A planned wait longer than this ends the session with a resume point. |
