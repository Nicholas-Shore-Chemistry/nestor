# NestOr queue rules

Read by the controller only, and only when the run's argument is a queue file. A bare § number means this file.

## 1. The queue file
- First line `# NestOr queue`; it lives in `<project>/orchestration/`, its name starts with `QUEUE` (the run skill
  pre-approves its `Edit`). Read it in full once at run start.
- One entry per line, `- [ ] <brief path>`, in run order; done: `- [x] <brief path> (<date>)`. Other lines are notes.
  A brief may rely on the entries above it being merged.
- **Filler.** An entry ending ` (filler)` runs only if the gate or tick line before its spawn has `bd=1` (burn-down);
  else pass it by. Only fillers left, no `bd=1`: end, status line "filler left for burn-down".

## 2. The loop
- **Next entry.** The first `- [ ]` entry (§1 Filler). None left: report the queue done and end.
- **Header only.** Read only the entry's header box (run skill header step).
- **Run it.** Then the run skill's next steps: gate or tick before the spawn, the spawn, return words, waits and
  timers (`controller.md` §2 and §3). Config prints and your own grunt: once per session. A fresh sub-orchestrator
  per entry, with that brief's work package and tag.
- **Tick.** On `WP-DONE`, after the report's tick: `Edit` the entry to `- [x]` with the date from that tick's `now`,
  add one line to the status file, then take the next entry. Its `CARRIED MINORS:` line goes into the next spawn
  prompt, after `NESTOR-CONFIG`.
- **Between entries** a gate that is not `GO` is the normal wait (`controller.md` §2, §3): the queue crosses a window
  reset by itself. Headless, the gate's stop there is a stop (§3).

## 3. Stop rule
- Any return word other than `WP-DONE` stops the queue: `BLOCKED`, `LIMIT`, a `ROTATE` you cannot follow, a gate
  `TIMEOUT`, a denied spawn, a denied `Edit` of the queue file. `WAIT` and `ROTATE` go as in a one-brief run;
  only their dead end stops it.
- Never skip an entry (fillers aside) or start a later one. The entry stays `- [ ]`.
- On a stop: write the resume point (`controller.md` §1), naming the queue file and the entry, tell the user, end.

## 4. Context between entries
- Before taking each entry after the first: if the latest tick's `ctx` is at or
  above `context.controllerK`, or is `?`, write the resume point and end. `/nestor:run <queue file>` in a fresh
  session goes on at the first `- [ ]` entry.
- Before an `Edit` to the status file (it grows), Read only its end (`offset`).
