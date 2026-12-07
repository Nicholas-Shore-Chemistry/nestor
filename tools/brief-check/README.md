# check-brief-models

Checks the `Models:` line of a NestOr brief against the seat rule in
[docs/writing-briefs.md](../../docs/writing-briefs.md) ("Models and effort"):

- every Opus implementation seat gives its reason in brackets: a security part, for example
  `T2 Opus, effort medium (session tokens)`, or a complicated task, `(complex: <what makes it hard>)`;
- an Opus review seat (the seat text names a review) needs no reason;
- no seat sets `effort high` up front. High effort comes only from the fix-round escalation.

Words in brackets are the reason and are not checked for `Opus` or `effort high`. A bracket counts as a security
reason when it names one of: security, auth, login, credential, secret, token, identity, role, access, permission,
gate, lock, CSP, migration, injection, sandbox, privacy. It counts as a complexity reason when it holds `complex:`
followed by text. The check cannot judge whether the reason holds; it makes the writer state it.

It exists because a brief's `Models:` line overrides the sub-orchestrator's table, and a writer who drafts a series of
briefs tends to copy the seats of the previous brief instead of reading the table again.

## Command line

```
node check-brief-models.mjs orchestration/BRIEF-*.md
```

Prints `OK`, or one line per finding and exits 1.

## As a hook

Run as a Claude Code `PostToolUse` hook, it reads the tool call from stdin and checks the brief the call wrote: the
`file_path` of `Write` or `Edit`, or for `Bash` the briefs named in the command plus any `orchestration/BRIEF-*.md`
changed in the last 120 s. Only files named `orchestration/BRIEF-*.md` outside an `archive/` folder are checked. On a
finding it exits 2 with the findings on stderr, so Claude sees them and fixes the brief in its next turn. Anything it
cannot parse passes.

Copy the script somewhere outside the repository, for example `~/.claude/hooks/`, and add to the `settings.json` of
the project you write briefs in (or your user settings):

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit|Bash",
        "hooks": [ { "type": "command", "command": "node ~/.claude/hooks/check-brief-models.mjs" } ]
      }
    ]
  }
}
```

The hook only reports; it never edits a brief and never blocks a tool call.
