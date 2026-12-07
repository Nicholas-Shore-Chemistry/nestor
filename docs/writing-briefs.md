# Writing briefs

A brief is a file. It is the only thing a sub-orchestrator or worker gets besides the config block, so it must stand
alone: assume no memory of earlier work and no chat history. You start a run with `/nestor:run <brief>`.

## What a brief holds

1. A header box for the sub-orchestrator. The pathway (`Pathway: slow` or `Pathway: fast`), the model and effort
   for each kind of agent (the `Models:` line, see "Models and effort"), and where a review is wanted. Add
   `Grunt: off` here if this run should not use a grunt, and `Minors: fix` if minor review findings must be fixed
   within this work package (see below). Name the work package here too. Keep the box within the brief's first 20
   lines: the controller reads only those and leaves the rest to the sub-orchestrator.
2. Goal. One or two sentences: what exists when the work is done.
3. Why. The reason, so that a worker can make a sensible call on a detail the brief did not foresee.
4. Spec. Where the requirements live, as paths, with the sections that apply. Don't paste whole documents, and
   don't point a task at a whole design document when it needs one part of it (see "Design documents").
5. Global constraints. Rules that hold for every task: branch names, commit identity, files that must not change,
   things never to print.
6. Review focus. What a reviewer should look hardest at.
7. Tasks. Each one lists the files it touches and a numbered set of steps with checkboxes. Give exact commands and say
   what counts as a pass.
8. Acceptance. The checks that decide whether the whole brief is done.
9. Open questions. Where questions for the owner go: a segment file in `docs/questions/`, one block per question,
   in the format of [open-questions.md](open-questions.md). Only blockers are asked before the run.

## Models and effort

A brief's `Models:` line overrides the sub-orchestrator's own choice, so a wrong seat there runs unchecked for the
whole work package. Implementation tasks on Opus are the largest avoidable cost of a run; reviews are a small part.

- **Take seats from the table, not from earlier briefs.** Before you write a `Models:` line, read the model table in
  `plugins/nestor/rules/workflow.md` §3, also when you write the fifth brief of a series. Don't copy the line of the
  brief before: its tasks had other risks.
- **Sonnet by default.** UI, schema, store, export, tests, docs and design text get Sonnet, medium effort (low for
  mechanical edits). That a task is large, or that several files must agree, is not on its own a reason for Opus.
- **Opus for an implementation task only in two cases,** each with its reason in brackets right after the seat:
  - Security-relevant work: auth, identity, roles, access lists, gate or lock enforcement, CSP, secrets handling, live
    data migration. Name the security part: `T2 Opus, effort medium (session token handling)`.
  - A complicated task, where a Sonnet build would likely leave bugs that one fix round does not clear, or would
    likely end up coded very inefficiently. Start the reason with `complex:` and name what makes it hard:
    `T3 Opus, effort medium (complex: incremental re-layout must stay linear in the number of notes)`.
- **Or keep the build on Sonnet and put Opus on the review.** For a complicated task that is often the cheaper
  choice: an Opus reviewer that catches the bugs or the inefficient code sends them back as fix findings. A review
  seat on Opus needs no reason in brackets.
- **No `effort high` up front.** Start at medium. The sub-orchestrator moves a task up one tier at fix round 3
  (see "Return words").
- One seat per task, separated by `;` or `. `, for example:

```
Models: T1 Sonnet, effort medium; T2 Opus, effort medium (role checks on the share route);
T3 Sonnet, effort medium. One review, Opus, effort medium.
```

The plugin checks this line for you. Its hook `check-brief-models.mjs` runs after every `Write`, `Edit` or `Bash`
call that saves an `orchestration/BRIEF-*.md` (briefs under `archive/` are skipped). On a finding it reports to
Claude, which fixes the line in its next turn; it never edits a brief or blocks a call. An Opus seat passes when its
brackets name a security part or hold `complex:` followed by text, or when the seat is a review. You can also run it
by hand: `node <plugin root>/scripts/check-brief-models.mjs orchestration/BRIEF-*.md` prints `OK` or the findings.

## Design documents

Every task that names a design document loads it, and every worker turn re-sends it. A design document that covers
several design aspects (screens, the data model, an interface, export) therefore costs every task that needs only
one of them.

- **Name the part, not the document.** Give the file and the section headings a task needs. A worker reads those
  sections with offset and limit, not the whole file.
- **Split a document that spans several aspects.** When a design document stretches over more than one design
  aspect, or past what a worker should load for one task (as a rule of thumb, around 30 KB), split it before you
  write the briefs that use it: one file per aspect (one screen, one topic) in a folder named after the document,
  and the original file kept as a short index with what every reader needs (principles, shared terms) and a table of
  the part files. Move the text unchanged; a split is not a rewrite.
- Make the split its own small brief: a mechanical task at low effort, with a check that the moved text is identical
  to the original. Point the briefs that follow at the part files.
- New design work goes into a part file of its own from the start, not onto the end of a large document.

## Sizing tasks

A worker stops at `worker.stopTurns` turns (see the defaults table in `how-it-works.md`) and hands
over through a file. Size each task to finish well inside that: one function or file section, one endpoint, one view.
If a task needs the worker to explore, split the exploring from the building. A worker that runs out of turns costs a
fresh start-up, and the next worker starts from the handoff, not from the old chat.

Parallel tasks must touch different files, and each worker runs in its own worktree.

A worktree is a fresh checkout, so git-ignored local files are missing there: a worker that needs `.env`,
`wrangler.jsonc`, seed data or generated files fails. List them in a `.worktreeinclude` file in the project root
(gitignore syntax); Claude Code copies every git-ignored file that matches into each worktree it creates, worker
worktrees included. For example:

```
.env
wrangler.jsonc
seed/
```

Never list secrets a worker shouldn't see: every worktree gets the matching files. A `WorktreeCreate` hook replaces
this copy step; then the brief needs its own setup step that copies the files.

A worktree also starts from the remote default branch (`main`), not from the branch the run works on. On a feature
branch, the earlier tasks' files are missing there. Two fixes, best used together:

- In the project's `.claude/settings.json`, set `"worktree": { "baseRef": "head" }`. Claude Code then bases each
  worktree on the current local `HEAD`, the orchestrator's branch included. It can't name a branch.
- Make the brief's first step `git merge --ff-only <run branch>`, then `git log --oneline -3` to check that the
  earlier tasks' commits are there. If the merge fails, the worker stops and reports.

The orchestrator merges the worker's branch into the run's branch, never into the default branch.

## Steps that can be checked

Write a step so that a script can tell whether it passed. "Run `npm test`; 0 failures" can be checked; "make sure it
works" cannot. Say what to do on failure only when the answer is mechanical. If the answer needs judgment, tell the
worker to stop and report.

## The grunt in a brief

A brief that says `Grunt: off` turns the grunt off for the run, whatever the config says. Without that line the
config decides: `grunt.controller` and `grunt.subOrch`. Name the mechanical chains in a task (a test run, a scan, a
polling loop) if you want a grunt to take them; the sub-orchestrator decides what to hand over.

## Minor review findings

A review that finds only minor issues starts no fix agent of its own. The sub-orchestrator adds the findings to the
next task brief of the work package that has not been dispatched yet, and keeps them in its handoff until then. After
the last task it fixes the few-line ones itself and runs the tests; the rest, and any fix it was not allowed to make,
end up as one line `CARRIED MINORS: HANDOFF-<wp>-review<n>.md <finding numbers>` in the status file and in its reply.
The line names the review's handoff file, so whoever picks the findings up can read them there. A security-relevant
minor always goes through the fix loop.

When you write the next brief of the same work stream, look for a `CARRIED MINORS:` line in the status file and fold
those findings into the brief's first task. In a queue the controller passes the line on to the next entry's
sub-orchestrator by itself. Put `Minors: fix` in the header box if this work package must finish with no open
minors: then every minor goes through the fix loop as before.

## Spawn heads

The controller and the sub-orchestrator build these. You only need to know them to read a log or a denial. Every
spawn prompt starts with:

```
NESTOR-RUN: <project> PATHWAY: <slow|fast>
```

A sub-orchestrator's prompt adds `NESTOR-TAG: <project>-<wp>-n<k>-<4 hex>`, and a grunt's has `GRUNT-TAG: <caller
tag>-grunt<n>-<4 hex>` instead. The config comes right under the head lines, then the brief path: a sub-orchestrator
gets its block (`config.mjs --print --role suborch`) and the worker line under it, a worker or reviewer only the worker
line (`NESTOR-CONFIG worker.stopTurns=<n>`), a grunt nothing. The spawn guard acts on the first two tags only. Don't
write them into a brief yourself.

## Return words

A sub-orchestrator writes `<project>/orchestration/HANDOFF-<wp>.md`, then replies in 15 lines or fewer, ending on one
word:

| Word | Meaning |
|---|---|
| `WP-DONE` | The work package is finished. |
| `ROTATE` | Context cap reached. A fresh sub-orchestrator continues from the handoff. |
| `WAIT` | The usage gate said no. A `CACHE:` line comes right before the word. |
| `LIMIT` | Any other wait longer than `worker.longWaitMin`. |
| `BLOCKED` | It needs you: a decision, a secret, a login, or a fix that failed four times. |

A task that fails its review gets fix rounds. At round 3 the work moves up one tier (Sonnet to Opus, or medium to high
effort). At round 4 the sub-orchestrator returns `BLOCKED`.

## Closing steps

Admin work that follows a finished work package (a status on a project board, a line in a progress file, a note
elsewhere) can be handed down instead of left to you. Closing steps go in one of two places:

- a `## Closing steps` section in `<project>/orchestration/rules.md`, for every work package of the project;
- a `Closing:` section in a brief, for that brief only.

With neither, nothing happens. After its last merge and before it writes `WP-DONE`, the sub-orchestrator sends the
steps as one task to a `general-purpose` agent on Sonnet at low effort, with the work package code, what was merged
and the handoff path. It runs them only on `WP-DONE`, never on `ROTATE`, `WAIT`, `LIMIT` or `BLOCKED`.

- Write each step so that it is scripted, has one result that can be checked, and needs no judgment: "append
  `<wp> done <date>` to `docs/PROGRESS.md`", "post the status note `<wp>: done` with tool X".
- The agent is an ordinary agent type on purpose. The grunt never runs closing steps: the MCP guard blocks its MCP
  writes. `nestor:worker` has no MCP tools.
- A step that calls an MCP write tool needs an allow rule for that tool in the project's `.claude/settings.json`. The
  agent runs in the background and can't answer a permission prompt, so without the rule the call is denied.
- A failed or denied step does not change the return word. It shows as one open point in the handoff and the reply,
  and you take it from there. There is no fix loop for closing steps.

The docs of the tool you report to may give a ready snippet for the project rules file.

## Queuing briefs

A queue file runs several briefs in one go: `/nestor:run orchestration/QUEUE.md`. It must sit in
`<project>/orchestration/` with a name that starts with `QUEUE` (`QUEUE.md`, `QUEUE-build.md`): the run skill
pre-approves `Edit` on those names only, so the controller can tick entries. You write the file; the controller only
ticks it.

```
# NestOr queue

- [ ] orchestration/BRIEF-B1-skeleton.md
- [ ] orchestration/BRIEF-B2-store.md
- [ ] orchestration/BRIEF-B3-bridge.md
```

- **Format.** The first line is exactly `# NestOr queue`; that is how the controller tells a queue from a brief. One
  entry per line, `- [ ] <brief path>`. Other lines are notes and are skipped.
- **Order.** Entries run top to bottom, one at a time. A brief may rely on the briefs above it being merged. Give
  every brief its own branch and say which branch it starts from, so that its workers can `git merge --ff-only` the
  earlier work as in a single run.
- **Ticks.** When a brief returns `WP-DONE` the controller changes its entry to `- [x] <brief path> (<date>)` and adds
  one line to `STATUS.md`. If the gate says no between two briefs, the controller waits for the reset as it does
  inside a brief, so a queue can run over several 5-hour windows unattended.
- **Stop rule.** Any other return word (`BLOCKED`, `LIMIT`, a gate `TIMEOUT`, a denied spawn, a denied edit of the
  queue file) stops the queue. The controller never skips an entry. It writes a resume point naming the queue and
  the entry, tells you and ends. Fix the cause, then start `/nestor:run <queue>` again.
- **Fresh sessions.** A session can't clear its own context. When the controller's context reaches
  `context.controllerK` between two briefs, it writes a resume point and ends. Start `/nestor:run <queue>` in a new
  session; it goes on at the first unticked entry.
- **Unattended.** The run skill's grants may not hold in the controller's later turns, so an interactive session
  can stop at a permission prompt for the queue or `STATUS.md`. For a run you leave alone, allow
  `Edit(./orchestration/QUEUE*.md)` and `Edit(./orchestration/STATUS.md)` in the project's `.claude/settings.json`.
- **Headless.** A headless run doesn't wait (see the README), so a queue in `claude -p` stops with a resume point at
  the first gate that isn't `GO`, as a single brief does.

### Filler briefs

An entry that ends with ` (filler)`, such as `- [ ] orchestration/BRIEF-F1-tests.md (filler)`, runs only while the
gate reports weekly burn-down (`bd=1`, see `how-it-works.md`): close to the weekly reset, with headroom that would
otherwise expire. Otherwise the controller passes it by and takes the next entry. When only fillers are left and
burn-down is off, the queue ends with the status line "filler left for burn-down"; start it again once the gate shows
`bd=1`.

A good filler is work you want done some time but not this week: test hardening, a docs refresh, a review of earlier
briefs. It must stand alone (no later entry relies on it, and it relies on nothing unmerged), be low-risk (small
diffs, easy to drop), and ask the owner nothing, because burn-down runs when nobody is watching.

## Example

A toy brief for a small task.

```
# Brief: slugify

Pathway: slow
Models: workers Sonnet, effort medium. One review, Sonnet, effort medium.
Grunt: off

Goal: `lib/slugify.js` exports `slugify(text)`, which lowercases, trims, replaces runs of non-alphanumeric
characters with one `-`, and strips leading and trailing `-`.

Why: page URLs are built from titles, and three places each do this differently.

Spec: `docs/urls.md`, section "Slugs".

Global constraints
- Branch `slugify` from `main`. Don't touch files outside `lib/` and `test/`.
- Commit messages in the imperative, one line.

Review focus: empty input, input that is only punctuation, non-ASCII letters.

Task 1: function and tests. Files: `lib/slugify.js`, `test/slugify.test.js`.
- [ ] Write the failing tests for the five cases in the spec.
- [ ] Run `npm test`. Expect 5 failures.
- [ ] Implement `slugify`.
- [ ] Run `npm test`. Expect 0 failures.
- [ ] Commit.

Task 2: replace the three copies. Files: `lib/urls.js`, `lib/feed.js`, `lib/sitemap.js`.
- [ ] Replace each local copy with an import of `slugify`.
- [ ] Run `npm test`. Expect 0 failures.
- [ ] Commit.

Acceptance: `npm test` passes; `grep -rn "function slug" lib/` finds only `lib/slugify.js`.
```
