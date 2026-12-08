# Changelog

## Unreleased

## 0.4.3

- New plugin hook `git-guard.mjs` (`PreToolUse` on `Bash`, every agent and the main session): denies blanket staging,
  `git add` with `-A`, `--all`, `-u`, `--update`, `-f`, `--force`, `--no-ignore-removal` or a whole-tree pathspec
  (`.`, `./`, `*`, `:/`, `:(top)`), and `git commit -a`/`--all`, also behind `git -C <dir>`, other global options and
  in compound commands. Staging by name passes. Fails open.
- Command rule (`workflow.md`, copied into every worker and reviewer brief) and `nestor:worker`: stage your files and
  your handoff by name once written. A sub-orchestrator had written "orchestration/* stay unstaged" into a brief that
  also asked for the handoff, and auto mode then denied the worker's `git add` of its own handoff.
- `workflow.md`: dropped the note that a pipe into `grep` or `tail` needs its own allow rule; the command rule allows
  no pipes.
- Docs wrap check skips lines that hold only an HTML tag, such as the README banner image.

## 0.4.2

- `docs/writing-briefs.md`: new sections "Models and effort" (take seats from the `workflow.md` §3 table, not from
  the previous brief; Opus builds only for security-relevant or complicated tasks, with the reason in brackets, or
  a Sonnet build with an Opus review; no up-front `effort high`)
  and "Design documents" (name the sections a task needs; split a design document that spans several aspects into
  one part file per aspect plus an index, as its own mechanical brief).
- New plugin hook `check-brief-models.mjs` (`PostToolUse` on `Write`, `Edit`, `MultiEdit`, `Bash`): checks the
  `Models:` line of each `orchestration/BRIEF-*.md` that is saved and reports findings to Claude, which fixes the
  line. Also runs from the command line.
- New add-on `nestor-questions` (`tools/questions`): a PyQt5 window that shows one open question at a time (number,
  status, Question, Assumption, Affects, Owner action, Claude's notes), wrapped and formatted, with a plain-text answer
  box. Overview bar with one chip per question, segment selector, "unanswered only" filter, light and dark themes
  (core tokens, instance overrides in `~/.config/nestor-questions/theme.json`), `Ctrl` `+`/`-` font size,
  `Alt+Left`/`Alt+Right`. It re-reads the file before every navigation and save (SHA-256), splices only the answer
  and the status word into the file as it is on disk, writes in place (owner, group and mode unchanged), asks before
  it overwrites an answer changed on disk, and keeps typed text as a draft after a 2 s pause.
- `tools/questions/install.sh`: checks Python, PyQt5 and the desktop session, prints the package command for apt-get,
  dnf, pacman or zypper and runs it only after `y`, offers a private venv instead, installs the script and a menu
  entry; `--check`, `--uninstall`, `--purge`.
- `tools/questions/migrate.py`: turns an older file with one table row per question into segment files; writes
  nothing unless every question appears exactly once and every answer reads back unchanged.
- `docs/open-questions.md`: the format (one block per question, one file per segment in `docs/questions/`, found
  by search, no index file). `docs/writing-briefs.md` points to it from "What a brief holds".

## 0.4.1

- Idle time per 5-hour window: `cost.mjs --windows --log <usage-log>` prints one row per window the log touches
  (reset, 5h peak, work packages merged, gate-wait and launcher-wait minutes, keep-warm chunk ends, cold resumes,
  sessions that ended at a closed gate) and a total; minutes between a reset and the next reading go to a `nowin`
  row. The cost line adds `idle=` (gate-wait intervals, from a non-`GO` `wait`, `keepwarm` or spawn gate to the next
  `GO`), split by window in `--json` (`idle_by_window`). Over the benchmark log it gives the six gate waits of about
  11 h and the review's peaks per window (#44).
- Keep-warm chunks log `--event keepwarm` instead of `wait` (`controller.md` §3; new event in `usage-gate.mjs`).
  Byte-neutral: shorter wording elsewhere in `controller.md` §3 (#44).
- `nestor-next` appends one `launcher-wait` line per shell wait to `<project>/orchestration/usage-log.jsonl`, also
  when the wait is cut short (#44).

## 0.4.0

- Keep-warm cap raised: `cache.keepWarmMaxMin` 180 -> 240. A gate wait of up to four hours now keeps controller and
  sub-orchestrator warm with the `KEEPWARM <n>` / `OK` blip instead of going cold; above `context.coldResumeK` a cold
  wait ended the session, which stopped a queue that closed early in a 5-hour window. The blip is documented with its
  cost in `docs/how-it-works.md`. No rule text changed (#44).
- ctx-meter dependency `^0.6.0` (first reading per session, #44).

- Weekly burn-down and 5-hour late window: the gate's lines now move with the clock (`effectiveLines()` in
  `usage-gate.mjs`). In the last `weekly.burnDown.hours` (36) before the weekly reset the weekly stop line rises over
  the last 24 hours from `weekly.stop` to `weekly.burnDown.stopMax` (97), and while at least
  `weekly.burnDown.minHeadroom` (5) points are left below it new work packages may start up to that line. In the last
  `fiveHour.lateMin` (40) minutes before a 5-hour reset each start line becomes the stop line minus
  `fiveHour.lateMarginPct` (10), if higher. Every gate result carries `weekly_hours_left`, `weekly_pace_pct`,
  `burn_down`, `late_window` and `lines`; the brief line adds `bd=1` and `late=1` when on. `--wait` and the spawn
  guard use the same lines. A weekly `NO-START` that burn-down will lift names the time it opens as `resets_at` and
  `wait_min`, so the launcher and a waiting controller wake then, not at the weekly reset.
  `weekly.burnDown.enabled=false` and `fiveHour.lateMin=0` give the 0.3.0 gate. With burn-down on, `weekly.stop` must
  be at most `weekly.burnDown.stopMax` (at most 98), or both go back to their defaults; with it off any `weekly.stop`
  stays valid. A failed `weekly.start`/`weekly.stop` pair now resets only those two keys (#44).
- Filler entries: a queue line ending ` (filler)` runs only on a gate or tick line with `bd=1`; when only fillers are
  left the queue ends with "filler left for burn-down" (`queue.md` §1). Queue controller start-up 33 221 -> 33 200
  bytes (shorter wording in `queue.md`), one-brief runs unchanged (#44).
- Cost line: new `scripts/cost.mjs` prints what one work package cost, from the usage log and the statusline
  snapshot: `cost 5h=29 7d=4 wall=31m wait=0m agents=7 (gp 6, nestor 1) usd=8.2`, with `--json` for the counts
  per agent type and the yield (USD per weekly point). The controller adds the line to each `WP-DONE` status line
  (`controller.md` §1); the run skill pre-approves the script. The statusline cost covers sub-agents. Byte-neutral
  for the controller: shorter wording in `controller.md` §1 and §2 (#44).
- Calibration per model: `calibrate.mjs` also fits one coefficient per model family (`pct_per_mtok_by_model`, with
  standard errors in `pct_per_mtok_se` and fit facts in `model_fit`). A family needs tokens in at least 30 intervals,
  the others share one free rest coefficient; collinear shares and coefficients at or below zero are reported, not
  fitted. `burn_pct` uses an agent's own family coefficient when fitted. The
  blended `pct_per_mtok` is unchanged (#44).
- Fitted cache-read weight: `calibrate.mjs` fits the cache-read weight from the data (cache reads against the other
  tokens at price ratios) instead of the price ratio 0.1, and uses it for every figure when the fit is not collinear,
  positive and its error is below 50 % of the value (`weights.fitted`, `cache_read_se`, `read_weight_fit`); otherwise
  0.1 stays with a note. `--price-weights` gives the old output (#44).
- Minor review findings: a review with only minor findings starts no fix agent (`workflow.md` §2, **Minors**).
  The findings go into the next undispatched task brief of the work package (in the handoff until then); after the
  last task the sub-orchestrator fixes the few-line ones itself, the rest become
  `CARRIED MINORS: HANDOFF-<wp>-review<n>.md <finding numbers>` in the status file and its reply, and a queue passes
  that line to the next entry. A security minor keeps the fix loop, and so do all minors with `Minors: fix` in the
  brief header. Start-up bytes 3 lower for the sub-orchestrator (13 964) and the controller (30 747), unchanged for a
  queue run (33 221, now an upper bound in the tests): shorter wording in `workflow.md` and `queue.md`, and the
  Review bullet points to the model table instead of repeating it (#44).
- Launcher: `tools/launcher/nestor-next.sh` starts the next session (`claude` with `/nestor:run <path>`) only when the
  gate lets a work package start, and otherwise waits in the shell until the blocking window's reset plus 2 minutes,
  so a closed gate costs no controller start-up. `--dry-run` prints the decision and the planned start. New gate flag
  `--lower-bound`: outside a session a stale 5h reading that already blocks counts as blocking (usage only rises);
  one that does not stays `NO-DATA`. No rule file changed (#44).

## 0.3.0

- Brief queue: `/nestor:run` takes a queue file (`orchestration/QUEUE*.md`, first line `# NestOr queue`, one
  `- [ ] <brief>` per line) and runs the briefs in order in one controller session, waiting across window resets
  between them. Any return word but `WP-DONE` stops the queue with a resume point; at `context.controllerK` the
  controller ends and a fresh `/nestor:run <queue>` goes on at the first unticked entry. Rules in the new
  `rules/queue.md`, read only for a queue. The controller now reads only a brief's header box (first 20 lines), for a
  single brief too (#39).
- Worker prompts carry absolute paths for brief, handoff and shared rules file; a worker whose handoff folder is
  missing stops and reports instead of writing elsewhere. A relative `orchestration/` path had let a worker resolve
  it against the workspace root. Byte-neutral: the duplicate fix-loop row left the model table (`workflow.md` §2, §3).
- Closing steps: admin work after a finished work package (a status update, a progress line) goes in a
  `## Closing steps` section of the project's `rules.md` or a brief's `Closing:` section. Before `WP-DONE` the
  sub-orchestrator sends it as one task to a Sonnet `general-purpose` agent; a failed step is an open point in the
  handoff, not a change of return word. `workflow.md` §2, docs in `writing-briefs.md` (#39).
- Usage gate: `weekly.start` now holds back new work packages only (`--action orch`); workers and Opus agents of a
  started one go on until `weekly.stop`, which still stops every action. On a weekly block `resets_at` and
  `wait_min` are the weekly reset (the later reset when the 5-hour line blocks too), every result carries
  `weekly_resets_at`, a non-`GO` `--brief` line adds `wreset=`, and a `--wait` under a weekly block no longer ends at
  a 5-hour reset (#40).
- `nestor-awake`: the heartbeat and status screen now show at least once, even when the end time passes during
  start-up. A very short `--max-hours` on a slow machine could end without either, which made a test fail at random
  on CI.

## 0.2.9

- Worktree workers now start from the run's branch. Claude Code bases a worktree on the remote default branch, so on a
  feature branch the workers missed the earlier tasks' files. `core.md` §2: off the default branch, a worktree
  worker's brief starts with `git merge --ff-only <branch>`, and the orchestrator merges the worker's branch into its
  own. Docs: `worktree.baseRef: "head"` in the project settings, plus a `git log` check (#35).

## 0.2.8

- Keep-warm is on by default (`cache.keepWarm: true`). With it off, a controller that waited at the gate before a
  spawn resumed its whole context cold, which its own rules forbid (#28).
- New config key `context.coldResumeK` (default 60): the controller may resume cold after a gate wait only while its
  context is at most this size. Above it, or with an unknown context size, it writes the resume point, tells you the
  reset time and ends the session. The config warns when the key is at or above `context.controllerK` (#28).
- Docs: list the git-ignored local files every worker worktree needs (`.env`, `wrangler.jsonc`, seed data) in a
  `.worktreeinclude` file; Claude Code copies them into each worktree it creates. `core.md` points to it (#24).
- Gate: a `--wait` result now carries `slept_min` (minutes the host slept during the wait, `slept=<n>` on the brief
  line) and `inhibit=ok|external|unavailable|off`. While it waits, the gate tries to hold a sleep lock
  (`systemd-inhibit`, `caffeinate`, `SetThreadExecutionState`) tied to its own pid, and releases it on every exit
  path. New config keys `gate.inhibitSleep` (default on) and `gate.awakeFile` (heartbeat of an outside no-sleep
  tool; a fresh one gives `inhibit=external`). The controller tells the user once when no lock is available. README:
  "Keeping the host awake" (#29).
- New tool `tools/keep-awake/nestor-awake` (Linux): started by you outside the sandbox, it holds `systemd-inhibit
  --what=sleep` while its Konsole window is open, writes the heartbeat the gate reads (`inhibit=external`) and stops
  after `--max-hours` (12). On KDE Plasma 5 it sets the AC lid action to "turn off screen" for the run and restores
  it on exit or at the next start after a crash (`--no-lid` skips it). `.desktop` launcher and install steps in
  `tools/keep-awake/README.md` (#29).
- Gate: the heartbeat counts when fresh (under two minutes); its `pid` is no longer checked, since a sandbox's own
  PID namespace never shows the tool's process and the gate reported `unavailable` with the tool running (#29).
- Tests: no agent's `disallowedTools` names `ToolSearch`, and an agent with a `tools:` list without it must send MCP
  work elsewhere (#24).

## 0.2.7

- Grunt: MCP reads. The grunt can now call the MCP read tools you list in `nestor/grunt-mcp-read.txt` in your Claude
  config folder, so a large MCP read can go through it and stay out of the caller's context. A new hook,
  `mcp-guard.mjs`, denies the grunt every other MCP tool; with no list there is none. A `*` in the list stays within one
  `__`-separated part, and a name with three or more underscores in a row matches only an exact entry. Writes stay
  with a stronger agent (#24).
- Sub-orchestrator: MCP tools are back. Its `tools:` list hid every MCP tool, so its one progress write per merge
  failed without an error. `nestor:nestor` and `nestor:grunt` now name what they must not have (`disallowedTools`):
  Claude Code has no `tools:` entry for every server. The grunt also loses `Agent`, `SendMessage` and `TaskStop` for
  good (#24).
- Docs: a table of which agent has which tools, and what to keep when you copy an agent to change it (#24).
- Tests: the 120-column wrap check also passes on a CRLF checkout.
- Big reads: a new rules file, `reads.md`, tells an orchestrator when to read a large result itself and when to send
  the read to the grunt. It goes by the caller's context and the expected result size. Workers read directly. The
  grunt hands back a file path, never the data, and marks instruction-like text in a result with `INJECTION:`. It
  never calls an MCP write tool. `grunt-use.md` points to it.
- Four new config keys set the bands: `grunt.readLowCtxK`, `grunt.readHighCtxK`, `grunt.readLowChars` and
  `grunt.readMidChars`. Each lower value must stay below its upper one.
- `extract.mjs`: pulls one query out of a tool result in the grunt's own transcript (`field`, `rows`, `headings`,
  `section`, `grep`), reached by `GRUNT-TAG` or `NESTOR-TAG`. It prints at most 60 lines unless told otherwise. With
  `--task` and `--label` it writes a new private file under `nestor/reads` in the config folder and prints only the
  path. It never writes through an existing file or a link, and reads overflowed results only from `tool-results`
  folders. The grunt's rules name it. A `{"content":"<text>"}` result is read as text, `--limit` also cuts one
  multi-line `field` value, and an unreadable or special overflow file gives a short error without its path.
- Rules: `reads.md` also says where MCP writes go: one Sonnet `general-purpose` worker, never the grunt or
  `nestor:worker`.

## 0.2.6

- Spawn guard: a `nestor:nestor` spawn counts as `orch` even without `NESTOR-TAG:`, and a spawn without `model`
  counts as `opus` (it inherits the orchestrator's model), except `nestor:worker` and `nestor:grunt`, which bring
  their own. A forgotten tag or model now gates at the stricter limit, not the looser `worker` one (#1).
- Usage gate: a window past its reset reports `five_hour`/`seven_day` as `null`, not `0`, next to `NO-DATA`; the
  unused `data_fresh` and `data_age_s` fields are gone (#1).
- `/nestor:run` pre-approves `config.mjs --print` only, not every `config.mjs` call: the grants pass to every agent of
  the run, so any of them could turn the gate off without a prompt (#1).
- `config.mjs` documents exit code 1 (unexpected error), and `/nestor:config` says what to do on it (#1).
- Rules: commits use single quotes (`git commit -m '<summary>'`), so a backtick or `$` in a message is no command
  substitution; the timer is `sleep <s>` with `<s>` = `gate.timerMin` × 60, not a conversion left to the model;
  `TaskStop` gets a `ToolSearch` hint; script forms are quoted like the run skill's grants; `<project>` is defined in
  `core.md`; the headless rule covers a sub-orchestrator's `WAIT`; run skill step 6 places a passed `HANDOFF-TEXT:`;
  a worker's long output goes into its handoff file (#1).
- Agent descriptions are shorter (about 700 → 380 characters in every session's agent list); `grunt-eval.mjs` prints
  `estimated net saving` instead of `weighted net saving` (#1).
- Docs: headless report-and-stop is the intended behaviour; the limits of the run's grants (`-p` turns, `bg.mjs`,
  untested path forms) and the honour system of the file grants are written down (#1).
- Tests: the command checker knows more tools, wrappers and `./script` forms; one check covers every `node` command
  in every skill against that skill's Bash rules only; plugin paths and the `rules/` folder are pinned; prose in the
  README, CHANGELOG and docs keeps the 120-column wrap; `how-it-works.md` headings are unique; test names say what
  they check instead of carrying planning IDs (#1).

## 0.2.5

- Grunt: a `sleep` named in a task runs again. The rule "Never use `sleep`" (meant for the grunt's own waits) made
  the grunt refuse a task's `sleep 1800` step and reply `FAILED` at once (live check 3 on 0.2.4). The rule now forbids
  only waiting with a `sleep` of its own; a `sleep` step runs like any other job.

## 0.2.4

- Grunt: a long job ends its wait as soon as it is done. The grunt starts it with the new `scripts/bg.mjs --done
  <file> -- <command>`, which writes `EXIT <code>` to `<file>` at the end, and waits with `wait.mjs --file <file>`.
  Live check 3 on 0.2.3 showed up to 9 minutes of extra delay: `wait.mjs` alone could not see a background job end,
  and sandboxed Bash calls do not share a process list. `bg.mjs` is not pre-approved, since it runs any command.

## 0.2.3

- Grunt: replies are filtered. New hook `reply-filter.mjs` on `SubagentHandback` (only for `nestor:grunt`) lets
  through `READY` or a coded report (`TASK <id>: DONE|FAILED|BOUNCED` … `GRUNT: tool_uses=… ctx=…`) and denies
  anything else, with a reminder to the grunt, at most twice per task. An interim note no longer uses up the grunt's one
  hand-back, and the caller spends no turn on it (live check 3 on 0.2.2: an interim `FAILED (interim)` reply, the
  real report refused, the run ended without the result).
- Grunt: waits for a long job with the new `scripts/wait.mjs --max 540` instead of `sleep 540`, which Claude Code
  blocks in the foreground. `wait.mjs` can return early on a file (`--file`, `--grep`) and is pre-approved by
  `/nestor:run`.

## 0.2.2

- Grunt: a long job no longer ends its turn. Since 0.2.1 the hand-back is the grunt's only reply, so a grunt that
  started a background job and ended its turn sent an early `IN PROGRESS` reply, and its real report was refused by
  the harness (one hand-back per task message). The grunt now waits inside the turn: a job over 9 minutes runs in the
  background, and the grunt checks it after each foreground `sleep 540`.
- Controller: tick only after a sub-orchestrator report or a merge and before a spawn, never on a grunt reply,
  a "completed" notice or a timer (live check 3 showed three needless ticks).

## 0.2.1

- Grunt replies arrived twice to a sub-orchestrator: the grunt sent its report by `SendMessage` and its hand-back
  carried it as well. In Claude Code 2.1.325 a background agent's hand-back reaches the agent that spawned it, not the
  main session. The grunt now has one reply channel, its hand-back; `REPLY: text|message` is gone from the task format
  (a stale `REPLY:` line is ignored) and `SendMessage` is no longer in the grunt's tools.
- `grunt.subOrch` now defaults to `true`: each sub-orchestrator keeps its own grunt. Its start-up reads
  `replies.md` and `grunt-use.md` as well (about 13.9k → 19.4k bytes). Turn it off with
  `/nestor:config` → `grunt.subOrch=off`, or `Grunt: off` in a brief.
- `core.md` §3/§4: `--path <slow|fast>` instead of `--path <p>` (a sub-orchestrator passed a project path).

## 0.2.0

- Rules split by role (`core`, `workflow`, `controller`, `grunt-use`, `replies`); `config.mjs --print --role`.
- Grunt rotation at 60k (`grunt.rotateK`), new `grunt.coldCtxK` 40. The two must satisfy `coldCtxK < rotateK`:
  a user config that sets only `grunt.coldCtxK` to 60 or more fails that check, and both keys fall back to defaults.
- Usage log lines carry `tag`, `session` and `event` (`usage-gate.mjs` / `tick.mjs --event`); stdout is unchanged.
- New `scripts/calibrate.mjs`: start-up tokens, growth per turn and weighted cost per agent type, `pct_per_mtok` fitted
  from the usage log, and `burn_pct` per finished agent. Measurement only; no gate reads it yet.
- `nestor:nestor` and `nestor:worker` now declare a `tools:` list, so they no longer load every tool definition, skill
  description and deferred tool name at start. Before: `nestor:grunt` about 15.0k, `nestor:worker` about 40.7k subagent
  tokens. After values are pending live verification. A worker task that needs MCP tools, web access or skills goes to
  an ordinary agent type.

## 0.1.1

- Depend on ctx-meter `^0.5.0`. For 0.x versions a caret range stays within the minor version, so `^0.4.0`
  never resolved ctx-meter 0.5.0 (brief report, faster `ctx-check`, `ctx-check --usage`).

## 0.1.0

First release.

- Three agents: `nestor:nestor`, `nestor:worker` and `nestor:grunt`, each with a 1-hour prompt cache.
- Four user-only skills: `/nestor:setup`, `/nestor:config`, `/nestor:run` and `/nestor:teardown`.
- A usage gate that reads ctx-meter's statusline snapshots and answers `GO`, `NO-START`, `STOP` or `NO-DATA`.
- A spawn guard hook that denies tagged spawns unless the gate says `GO`, and fails open on its own errors.
- One user config file with presets (Standard, No 5h limit (Ultra), Custom) and a config script.
- A switch for the whole gate and a switch for the 5-hour part only.
- Core and workflow rules for levels, pathways, waiting, context caps and briefs.
- A context check that finds ctx-meter's `ctx-check` in the plugin cache.
- An optional grunt log summary, `grunt-eval.mjs`.
- Documentation: how it works, writing briefs, add-ons.
