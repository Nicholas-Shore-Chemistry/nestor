# NestOr workflow rules

How a task is planned, briefed, built, checked and recorded.

## 1. Short contexts
Every turn re-reads the whole context: **keep contexts short**, split the work. **Restart instead of carrying on**:
hand over through files (brief, handoff, status file), never chat history. **Output is the expensive token type**:
don't echo files, diffs or code; reports go to files, replies at most 15 lines; task detail goes in briefs.

## 2. The loop
- **Plan.** Break the work into atomic tasks that can each be checked on their own: one function or file section,
  one endpoint, one view. Size each task to finish well inside `worker.stopTurns`.
- **Brief.** One self-contained brief file per task: the goal, the interfaces it uses, the files it may touch,
  acceptance tests, and explicit boundaries. Give the agent absolute paths of brief, handoff and shared rules file,
  the brief's constraints and only the interfaces it uses; no summaries of earlier tasks, plans or diffs.
- **Dispatch.** Pick model and effort from §3, within `core.md` §2, on a `GO` tick `core.md` §3 lets you rely on.
- **Implement.** The worker writes the code, runs the tests, commits and writes its report into its handoff file,
  `<project>/orchestration/HANDOFF-<wp>-<task>.md` (a reviewer: `HANDOFF-<wp>-review<n>.md`). At `worker.stopTurns`
  turns, or earlier if its context nears autocompact, it stops, writes the handoff (done, open, next step) and reports;
  a fresh agent takes over.
- **Worker rules**, for agent types that never see these files: put them into the run's shared rules file
  (`<project>/orchestration/rules.md`): the stop with handoff, replies at most 15 lines, filtered test output and the
  command rule; put the command rule into every worker and reviewer brief as well. The command rule: each
  command a single plain `node`, `git` or `sleep <n>` command, with no `&&`, `;`, pipes, heredocs, `$(...)`,
  redirections, `cd` or `VAR=value` prefixes; commit with `git commit -m '<summary>'`, one more `-m '<paragraph>'` per
  paragraph, no `'` inside; write only your own handoff, at its given path (folder missing: stop and report), never
  `rules.md`.
- **Verify with scripts first**: tests, linter and type check through Bash, verbose output filtered to failures (a
  dot reporter, the runner's filter flags, or a file read in part; a pipe into `grep` or `tail` needs its own
  allow rule). Read only the part of a file or log you need. A browser only for what only a browser shows, text
  extraction over screenshots.
- **Review.** Per task or bundle (`core.md` §2); re-reviews as in §3.
- **Minors.** Only minor findings: no fix dispatch; add them to the next undispatched task brief (until then, in
  the handoff). No task left: fix few-line ones yourself, tests after (denied: carry it); carry the rest as
  `CARRIED MINORS: HANDOFF-<wp>-review<n>.md <finding numbers>` in status file and reply. A security minor goes to
  the fix loop; with `Minors: fix` in the brief, all do.
- **Fix loop.** Send the exact error to a fix dispatch. At fix round 3, not later, escalate one tier up (Sonnet to
  Opus, or medium to high effort). At fix round 4, return `BLOCKED`. Split a final-review fix wave per finding
  group: minors to Sonnet, security to Opus.
- **Record.** A line in the project's status file at every merge.
- **Closing steps**, before `WP-DONE` only: send `rules.md`'s `## Closing steps` and the brief's `Closing:` as one
  task to `general-purpose`, Sonnet, low effort, with WP code, merges and handoff path; never the grunt or
  `nestor:worker`. A failed step is an open point in handoff and reply; the return word stands.

## 3. Model and effort
Pick the cheapest seat that gets the task right the first time. **Lower effort before changing model.** Always pass
`model` and `effort` on every spawn: an omitted model inherits the orchestrator's.
| Work | Who | Effort |
|---|---|---|
| Controller and sub-orchestrator (plan, dispatch, rulings, merges) | Opus | medium |
| Security-relevant implementation: auth, identity, roles, access lists, gate or lock enforcement, CSP, secrets handling, live data migration | Opus | medium; high at fix round 3 |
| Routine coding: backend rules, UI, helpers, tests | Sonnet | medium; low for mechanical edits |
| Judgment-heavy design (rare; record why) | Opus | medium |
| Docs, READMEs, changelog | orchestrator, or Sonnet with a terse fact list | low to medium |
| Review of security-relevant diffs; final whole-branch review | Opus | high |
| Review of routine diffs; scoped re-review of a larger fix round | Sonnet | medium |
| Re-review of a small fix | the orchestrator reads the diff | none |
| Read-only search and exploration | Sonnet (Explore) or Haiku | low; summary back, not file dumps |

## 4. Parallel work, commands and denials
- Parallel work (`core.md` §2) saves wall clock time, not usage, and it raises the 5h peak.
- A denied action is a result: stop and report it. Never reach the same result another way.
- NestOr's own steps keep the command rule (§2), no `mkdir`, `ls`, `cat`, `test`, `pwd` or `date`; read
  files with the Read tool (a headless run denies the rest).
  The usage gate creates `orchestration/` itself and prints `now`.
- In `<project>/orchestration/` an orchestrator writes only `HANDOFF-*.md`, `STATUS.md` and `rules.md`, the three
  names the run skill pre-approves. The gate writes its own log; no agent writes it.
