<img width="1536" height="624" alt="nestor-crop" src="https://github.com/user-attachments/assets/0a1c01f8-931a-4a23-80f5-b4b1a722e464" />


# NestOr

NestOr lets you start a long Claude Code job and walk away. A usage gate checks your 5-hour and weekly limits before
every spawn, so the job stops short of them and picks up by itself after the window resets. You write a brief; a main
session hands the work to sub-orchestrators, workers and reviewers. The work is split into small pieces, and reviewers
check each task or bundle. If the gate can't read your usage, it denies the spawn instead of letting it through.

Briefs can also go into a queue that runs for days, across window resets, without anyone starting sessions. Near the
end of the week the gate lets that queue spend headroom that would otherwise expire.

## What you get

NestOr brings three agents: `nestor:nestor` runs one work package, `nestor:worker` takes a worker that waits more than
5 minutes on an external job, and `nestor:grunt` is an optional Haiku helper for mechanical jobs. It brings four skills,
`/nestor:setup`, `/nestor:config`, `/nestor:run` and `/nestor:teardown`. You start each one yourself, and none is loaded
into a session until then, so sessions that don't orchestrate carry no NestOr skill text. A hook on `Agent` and `Task`
denies a NestOr spawn when the usage gate says no, and a hook on file writes checks the `Models:` line of each brief
you save (see [docs/writing-briefs.md](docs/writing-briefs.md), "Models and effort"). Short rules for levels,
pathways, waiting and context limits are read only during a run.

Two shell tools come with it. `nestor-next` ([tools/launcher](tools/launcher/README.md)) waits in your shell until the
gate opens and only then starts a session; `nestor-awake` ([tools/keep-awake](tools/keep-awake/README.md)) keeps a
Linux host from sleeping while a run waits. Afterwards, `cost.mjs` reads the usage log and prints what a work package
or a 5-hour window cost, and `calibrate.mjs` fits what each agent type costs on your plan.

## Requirements

- Claude Code 2.1.248 or later.
- Node on your PATH.
- On Windows, Git for Windows. ctx-meter's setup needs Git Bash and stops without changing anything if it can't find it.
- A plan whose statusline carries `rate_limits`. Without it, set `gate.enabled` to `false` (the setup offers this).

## Install

```
/plugin marketplace add Nicholas-Shore-Chemistry/nestor
/plugin install nestor@nestor
/ctx-meter:setup
/nestor:setup
```

The marketplace holds two plugins, `nestor` and `ctx-meter`, and the install of `nestor` pulls in `ctx-meter`.
`/ctx-meter:setup` wires the statusline that records your usage. `/nestor:setup` refuses to run until that is done,
which is why the two setups come in this order. After `/ctx-meter:setup`, restart Claude Code fully and send one
message, so the first usage snapshot exists, and only then run `/nestor:setup`. Run straight after, it finds no
snapshot and offers nothing about the gate. If it offers to switch the gate off (snapshots exist but none holds usage
limits), that fits an API key; on a subscription, say no and ask again after one more message.

`/nestor:setup` checks your Claude Code version, sets `statusLine.refreshInterval` so the usage data keeps refreshing,
and offers to switch off the gate or its 5-hour part if the snapshots hold no data for them. It backs up
`settings.json` first. If the gate later reports stale data (`NO-DATA`), run `/nestor:setup` again.

Claude Code refreshes an installed plugin only when its version number changes. If you install from a branch or from a
commit between releases, the code can change while the version stays the same, and `/plugin update` then keeps the old
cached copy. Uninstall and install again to get the new code.

## First run

Optionally look at the limits with `/nestor:config` (below). Then write a brief (see
[docs/writing-briefs.md](docs/writing-briefs.md)) and start the run:

```
/nestor:run <brief>
```

The session that runs this becomes the controller. It reads the rules, prints your config, checks the gate and spawns a
sub-orchestrator for the brief. If the gate says no, the run waits and starts itself when your window resets.

NestOr's own steps are single plain commands: its scripts, which the run pre-approves, `git` and `sleep`. The commands
and edits your brief asks for need your own permission rules. Don't add `Bash(node:*)` for NestOr: it lets an agent run
any code, and an interactive run doesn't need it. It does not cover a `-p` run's later turns (below) or a grunt's
`bg.mjs`, which runs any command and so is never pre-approved. See "What the run skill pre-approves" in
[docs/how-it-works.md](docs/how-it-works.md).

Keep an interactive Claude Code session open for the whole run. The statusline only runs there, and without it the gate
has no fresh data. After a window reset the gate answers `NO-DATA` until a model turn in a session brings a new reading
(about a minute). The first check after a fresh install gets `NO-DATA` too if no snapshot exists yet. Nobody has to sit
at the keyboard, but the session has to stay open.

Headless runs (`claude -p`) stop instead of waiting, by design. A headless session writes no usage data, so the gate
reports its verdict, the run writes its resume point and exits, and whatever scheduled it starts it again later. Set
`NESTOR_HEADLESS_WAIT=1` to make it wait anyway. The tool permissions the run skill grants last only for the skill's
own turn, so later controller turns in a `-p` run may be denied; give a `-p` run the same script rules through
`--allowedTools` or your settings. Without them the handoff arrives in the reply as `HANDOFF-TEXT:` instead of as a
file, and the controller's context check may fail.

## Queueing builds

A build that needs more than one brief goes into a queue file: `orchestration/QUEUE.md`, or any name there that starts
with `QUEUE`, with `# NestOr queue` as its first line and one `- [ ] <brief>` per entry. `/nestor:run` takes that file
in place of a brief and works down the list in one controller session. For each entry it gates, spawns a fresh
sub-orchestrator and ticks the entry on `WP-DONE`; when the gate closes in between, it waits for the reset as it would
inside a brief, so the queue crosses 5-hour windows on its own. It never skips an entry. Any other return word stops
the queue with a resume point, and so does a controller context that has reached `context.controllerK`; a fresh
`/nestor:run <queue>` then goes on at the first unticked entry. Since a brief may rely on the ones above it, give each
its own branch and name the branch it starts from. A queue you leave alone is best started from your shell with
`nestor-next <project> orchestration/QUEUE.md`, which reads the gate without a model turn and sleeps until the blocking
window resets, so no session pays its start-up only to wait. The queue's controller does little more than gate, spawn
and tick, and `-- --model sonnet` at the end of that line runs it on Sonnet; the sub-orchestrator stays on Opus. An
entry that ends in ` (filler)` runs only during weekly burn-down. A short standing list of self-contained jobs, such as
test hardening or a docs pass, then takes up the last points of a week and nothing earlier. Two queues may run at
once, but never in one checkout. NestOr has no guard against two runs that share a working tree, with their branch
switches and status writes, so each queue gets its own git worktree. For an unattended queue, allow
`Edit(./orchestration/QUEUE*.md)` and `Edit(./orchestration/STATUS.md)` in the project's `.claude/settings.json`, or
the controller can stall at a permission prompt. The format and stop rule in full are under "Queuing briefs" in
[docs/writing-briefs.md](docs/writing-briefs.md).

## Configure

Type `/nestor:config`. It shows what is set, offers a preset and walks you through the rest. Everything lives in one
file, `nestor/config.json` in your Claude config folder, which holds only what you changed.

Skip the questions by adding a word:

- `/nestor:config show` prints every value and says whether it comes from the file or is a default.
- `/nestor:config standard` keeps every default.
- `/nestor:config ultra` switches the 5-hour check off, for plans that have no 5-hour limit. The weekly limits still
  apply.
- `/nestor:config reset` empties the file, so every value is its default.

Presets and reset replace your earlier changes. If the file holds any, or can't be read cleanly, the skill asks before
it goes on. Without a word, you can also pick Custom and go through the settings group by group.

The gate's lines are percentages of your plan's windows. Each 5-hour pathway has a start line per kind of spawn
(orchestrator, worker, Opus agent) and a stop line. The weekly limit has a start line, which holds back new work
packages only, and a stop line for everything. Two of them move with the clock. In the last 40 minutes before a 5-hour
reset the start lines rise to 10 points below the stop line, because whatever runs past the reset is billed to the
next window. In the last 36 hours before the weekly reset, burn-down lets new work packages start as long as 5 points
of headroom are left, and over the last 24 hours it raises the weekly stop line to 97. Both can be switched off. The
defaults, and how to run the script from a terminal, are in
[docs/how-it-works.md](docs/how-it-works.md#the-config-file).

## What the guard does and doesn't

A NestOr spawn carries a `NESTOR-RUN:` line in its prompt. The guard runs the usage gate for those spawns and denies
them unless the verdict is `GO`. Any other spawn passes untouched, so normal work isn't affected.

The guard enforces the usage gate and nothing else. How many agents run at once, the context caps and the other rules
are kept by the orchestrators themselves. If the guard itself crashes, the spawn goes through. If the gate has no data
to read, it answers `NO-DATA` and the spawn is denied. The reasoning is in [docs/how-it-works.md](docs/how-it-works.md);
project rules and extra agents are in [docs/add-ons.md](docs/add-ons.md).

The grunt is optional. It is on for the controller and each sub-orchestrator by default; `grunt.subOrch=off` in the
config or `Grunt: off` in a brief switches it off. The benchmark below ran with it off, so nothing is claimed about
what it does for your usage.

## Keeping the host awake

A run waits for hours at times: for the usage window to reset, or between keep-warm turns. If the computer sleeps
then, the cache expires and running workers stall. While it waits, the usage gate tries to hold a sleep lock
(`systemd-inhibit` on Linux, `caffeinate` on macOS, `SetThreadExecutionState` on Windows) and releases it when the
wait ends. Its result says `inhibit=ok` when that worked and `inhibit=unavailable` when it did not, and `slept=<n>`
when the host slept anyway. The controller tells you once when the lock is unavailable.

- A sleep lock doesn't stop sleep on lid close on most systems (logind `HandleLidSwitch`, KDE PowerDevil, macOS
  outside clamshell mode). Keep the lid open, or the machine on power with an external display.
- On battery, the system may sleep or hibernate at low charge regardless of the lock.
- Inside a sandbox that blocks the system bus (Claude Code's bubblewrap sandbox on Linux), the lock is unavailable.
  Start `nestor-awake` ([tools/keep-awake](tools/keep-awake/README.md)) in your desktop session instead: while its
  window is open it holds `systemd-inhibit --what=sleep`, writes a heartbeat to `gate.awakeFile` (default
  `/tmp/nestor-awake.json`) and the gate reports `inhibit=external`. On KDE Plasma 5 it also sets the AC lid action
  to "turn off screen" for the run and puts your setting back on exit (`--no-lid` skips that). It stops after 12
  hours (`--max-hours`). Linux only.
- On a dedicated box that never sleeps, `gate.inhibitSleep=false` turns the lock off.

## What a run costs

Every gate call writes a line to `orchestration/usage-log.jsonl`. When a work package ends, the controller adds a cost
line to its `WP-DONE` status line, for example `cost 5h=29 7d=4 wall=31m wait=0m idle=0m agents=7 usd=8.2`.
`cost.mjs --windows --log orchestration/usage-log.jsonl` prints one row per 5-hour window: its peak, the work packages
merged in it, and the minutes spent waiting at the gate or in the launcher. In an unattended queue those idle minutes
are lost time even when no limit was ever reached, so the row is worth a look after each run. `calibrate.mjs` fits the
log against the session transcripts and tells you what each agent type and model costs in points of your plan. Both
are described in [docs/how-it-works.md](docs/how-it-works.md).

## How NestOr has been benchmarked

NestOr was measured on real work. Over ten days one Pro account ran 27 controller sessions on a
single software project: first five design briefs, frozen before the first run so that no brief changed between NestOr
versions, then a series of build briefs, all on the slow pathway with the grunt off. The gate logged 326 readings, and
`calibrate.mjs` fitted 147 intervals of them against the token counts in the transcripts, with a residual of about
1.4 points. The 5-hour limit was never hit. The highest reading was 84 %, and the one `STOP` came from agents that kept
working after their start line had closed. A brief cost a median of about 29 points of a 5-hour window and 4 points of
the week, and ran for 25 to 40 minutes when the gate did not hold it; workers took about three quarters of that, the
controller and the sub-orchestrator the rest. On Pro the weekly limit binds first. One weekly point cost about 7.3
five-hour points, so a week holds about nine windows filled to 80 %. The one full week measured reached 89 % of the
weekly limit, and what left the rest unused was never speed: a weekly start line that closed with a day to go, an
empty queue on the last day, and about 11 hours of gate waits in which nothing ran. Burn-down, the late 5-hour window,
filler entries, the launcher, the per-model fit and the cost and idle lines in 0.4.0 and 0.4.1 came out of these
numbers. They come from one account and one project, and any other use of the same plan in those hours (claude.ai,
interactive sessions) lands in the same readings. Read them as an order of magnitude for your own plan.

## Add-ons

Two desktop tools ship with NestOr. Neither is a plugin: you install each as your desktop user, outside Claude Code.

- **NestOr awake** ([tools/keep-awake](tools/keep-awake/README.md)) keeps a Linux host awake while its window is
  open, for unattended runs (see "Keeping the host awake").
- **NestOr questions** ([tools/questions](tools/questions/README.md)) shows the open questions of a project one at a
  time, large and wrapped, with an answer box below. It saves the answer into the same file, in place, while Claude
  may be writing to that file too. The file format is in [docs/open-questions.md](docs/open-questions.md); a brief
  names it for questions the owner should answer between runs. Linux, Python 3.9+ and PyQt5; `install.sh` checks
  the prerequisites and installs only after you confirm.

## Uninstall

```
/nestor:teardown
/plugin uninstall nestor@nestor
```

`/nestor:teardown` puts back the `statusLine.refreshInterval` that setup changed. It asks before it deletes your
config. It doesn't remove the plugin, hence the second command.

ctx-meter stays installed and its statusline stays wired. To remove it too, run `/ctx-meter:teardown`, then
`/plugin uninstall ctx-meter@nestor`.

## Not verified

- What an Ultra account's `rate_limits` holds. The 5-hour off switch is built for it but tested on fixtures only.
- macOS. Real runs have been on Windows and on Linux (KDE Plasma 5), and the automated tests run on Ubuntu and
  Windows. The `PowerShell` tool in the grunt's tool list is not verified outside Windows: the Linux runs had the
  grunt off.
- An install from the hosted repository. The hook in a subagent, `SendMessage` resume, the 1-hour cache and
  `${CLAUDE_PLUGIN_ROOT}` were proven by loading the plugin from a local folder.
- Whether the first Claude Code version that supports plugin `dependencies` is older than 2.1.248. The floor is
  proven for the cache setting.
- The grunt's effect on usage, as said above.
- NestOr questions outside KDE Plasma 5 on Ubuntu 24.04, and `install.sh` on Fedora, Arch and openSUSE (tested
  with stand-ins for their package managers only).

## Credit

Uses ctx-meter, created by Ovid and extended by Nicholas Shore.

## Licence

MIT, Copyright (c) 2026 Nicholas Shore. See [LICENSE](LICENSE).
