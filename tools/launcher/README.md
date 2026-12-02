# nestor-next

Starts the next NestOr session only when the usage gate lets a work package start, and waits in your shell while it
does not. A session started into a closed gate pays the controller's start-up first and then waits inside the session;
this script waits without any model turn instead. Run it yourself, outside Claude Code's sandbox; nothing is installed
into `~/.claude`.

```
nestor-next <project dir> <brief or queue path> [--path slow|fast] [--max-wait-h <n>] [--root <plugin dir>]
            [--dry-run] [-- <claude options>]
```

What it does:

1. Reads the gate with `node <root>/scripts/usage-gate.mjs --path <p> --action orch --lower-bound --brief`. The
   statusline writes snapshots only while a session runs, so outside a session the reading may be stale. A stale
   reading of a window that has not reset is a lower bound, since usage only rises: if it already blocks, the gate
   says `NO-START` or `STOP` (reason ends in `lower bound`); if it does not, the gate says `NO-DATA`.
2. `NO-START` or `STOP`: sleeps until the blocking window's reset plus 2 minutes (`reset=` in the gate line; for a
   weekly block that is the weekly reset), then reads the gate again. It sleeps in steps of at most a minute against
   the wall clock, so a host that slept wakes on time.
3. `GO`, or `NO-DATA` (a stale reading that does not block, a reset that has passed, or no snapshot yet): starts
   `claude` interactively in the project folder with `/nestor:run <path>` as the first prompt. The session's first
   gate call takes a fresh reading. Never `claude -p`: a headless session writes no snapshots, so the gate would see
   nothing new.

Options:

- `--path slow|fast`: the gate pathway, as in the brief (default `slow`).
- `--max-wait-h <n>`: if the planned start is more than `n` hours away, exit 3 at once instead of waiting
  (default 168, one week).
- `--root <dir>`: the `plugins/nestor` folder whose gate to read. Default: the one in the repo this script sits in
  (symlinks are followed), or `NESTOR_ROOT`. Use the clone your Claude Code loads, so gate and run agree.
- `--dry-run`: prints the gate line and the decision, `decision=start` or
  `decision=wait start_at=<UTC> wait_min=<n> (<local time>)`, and starts nothing.
- `-- <options>`: passed to `claude` before the prompt, for example `-- --plugin-dir <dir>`. A shell function named
  `claude` is not seen by this script; pass its options here.

Each wait is logged: when it ends, or is cut short by Ctrl-C or `SIGTERM`, the script appends one line to
`<project>/orchestration/usage-log.jsonl`: `event: "launcher-wait"` with `start`, `end`, `waited_min`, the gate's
`verdict` and `reason`. `cost.mjs --windows` counts these minutes as `launcher=` (see `docs/how-it-works.md`).

Keeping the host awake: the script takes no sleep lock of its own. Before its first sleep it checks for a fresh
`nestor-awake` heartbeat ([tools/keep-awake](../keep-awake/README.md), file `gate.awakeFile`). Without one it says once
that the host may sleep, and waits anyway.

Exit codes: the session's own when it started; 0 for a dry run; 2 for a bad argument (also a brief or queue path
with a space), a missing gate, a gate `ERROR` or a blocking verdict without a reset time; 3 when the start is beyond
`--max-wait-h`.

## Install

```
ln -s "$PWD/nestor-next.sh" ~/.local/bin/nestor-next
```

A symlink, not a copy, so the default `--root` still finds the plugin next to the script.

## Limits

- Bash with GNU or BSD `date`; Linux and macOS. Not for Windows (the tests skip there).
- A reading the script takes while another session runs is fresh and decides as in that session.
- After the wait it starts the session as soon as the reset has passed; whether usage spent elsewhere since then
  (claude.ai, another session) blocks again is for the session's first gate call to see.
