# NestOr queue rules

Read by the controller only, and only when the run's argument is a queue file. A bare § number means this file.

## 1. The queue file
- Its first line is `# NestOr queue`. It lives in `<project>/orchestration/` and its name starts with `QUEUE`, the
  name the run skill pre-approves for `Edit`. Read it in full once at run start.
- One entry per line, `- [ ] <brief path>`, in run order. A done entry reads `- [x] <brief path> (<date>)`. Other
  lines are notes: skip them.
- The entries run in that order. A brief may rely on the ones above it being merged.

## 2. The loop
- **Next entry.** Take the first `- [ ]` entry. None left: report the queue done and end the session.
- **Header only.** Read only the entry's header box (the run skill's header step), never the whole brief.
- **Run it.** Go on with the run skill's steps after the header step: gate or tick before the spawn, the spawn, the
  return words, waits and timers (`controller.md` §2 and §3). The config prints and your own grunt happen once per
  session, for the first entry. A fresh sub-orchestrator per entry, with the work package and tag of that brief.
- **Tick.** On `WP-DONE`, after the report's tick: `Edit` the entry to `- [x]` with the date from that tick's `now`,
  add one line to the status file, then take the next entry. Its `CARRIED MINORS:` line goes into the next spawn
  prompt, after `NESTOR-CONFIG`.
- **Between entries** a gate that is not `GO` is the normal wait (`controller.md` §2, §3): the queue crosses a window
  reset by itself. Headless, the gate's stop there is a stop (§3).

## 3. Stop rule
- Any return word other than `WP-DONE` stops the queue: `BLOCKED`, `LIMIT`, a `ROTATE` you cannot follow, a gate
  `TIMEOUT`, a denied spawn, a denied `Edit` of the queue file. `WAIT` and `ROTATE` are handled as in a one-brief
  run first; only their dead end stops it.
- Never skip an entry or start a later one. The entry stays `- [ ]`.
- On a stop: write the resume point (`controller.md` §1), naming the queue file and the entry, tell the user, end.

## 4. Context between entries
- A session cannot clear itself. Before taking each entry after the first: if the latest tick's `ctx` is at or
  above `context.controllerK`, or is `?`, write the resume point and end. `/nestor:run <queue file>` in a fresh
  session goes on at the first `- [ ]` entry.
- Before an `Edit` to the status file, which grows with every entry, Read only its end (`offset`).
