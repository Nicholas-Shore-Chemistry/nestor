# Open questions

Questions only the owner can answer are written down, each with the assumption the build takes until the answer comes.
This page is the format. The viewer `nestor-questions` ([tools/questions](../tools/questions/README.md)) shows one
question at a time and writes the answer back into the same file.

## When to ask

- Before a run, ask only the blockers: a question whose answer changes what gets built first.
- Park the rest in a segment file with an assumption, build on the assumption, and let the owner answer between runs.
- One question per block. Number them `Q<n>` per project, across all segment files; a number is never reused.

## The folder

```
docs/questions/
  README.md                 # this format, one screen; written once
  R01-method.md             # one file per round or build segment
  R17-screens-a.md
```

- A segment file starts with `# R17 — screens-a design gaps (2026-11-29)`, a short intro, then the blocks.
- There is no index file. To find `Q154`, search for `^### Q154 ` in `docs/questions/` and read that one segment, not
  the folder. The viewer builds its segment list from the folder.
- To see what waits for Claude after the owner has answered: search for `· answered`, or read only the segment files
  whose modification time changed.
- A project with a single `docs/OPEN-QUESTIONS.md` in this format works too; it counts as one segment.

## One block per question

```markdown
### Q192 · open
**Question:** Q44 and Q87 call the auto-compact threshold an instance setting …
**Assumption:** 80 % of the context window, one named constant …
**Affects:** `ui/strip-model.ts`, 05 "Session strip"
**Owner action:** Confirm, or name another default.
**Answer:**
Free text of the owner, any number of lines and paragraphs.

**Resolved 2026-11-22:** worked into 05 by brief B7b.
```

- A block runs from its `### Q<n> · <status>` line to the next `#`, `##` or `###` heading or a `---` line.
- The four fields may run over several lines; each ends where the next `**Field:**` line starts.
- The answer runs from the `**Answer:**` line to the first note line or the end of the block.
- A note line starts with a bold lead that holds a date, such as `**Resolved 2026-11-22:**`,
  `**Partly 2026-11-23:**` or `**Confirmed 2026-11-23**`. Claude writes notes after the answer; the viewer shows them
  read-only and never changes them.
- Status words: `open`, `answered`, `resolved`, `partly`, `dropped`. The viewer sets `open` to `answered` when it
  saves a non-empty answer (and back to `open` when the answer is emptied). Only Claude sets `resolved`, `partly` and
  `dropped`.
- An answer line that would end the block or start a note (`### `, `## `, `# `, `---`, a dated bold lead) is saved
  with a leading `\`, which also keeps it literal in any markdown reader.
- Blocks need no table, so the rule against `|` in table cells does not apply inside them. Tables elsewhere in the
  file keep it.

## Writing to the files while the owner answers

The owner's viewer and Claude may write the same file during a run. Neither side needs a lock:

- The viewer re-reads the file before every navigation and every save and compares a SHA-256. It splices only the
  answer and the status word of one block into the file as it is on disk now, checks that every other byte is
  unchanged, and writes in place (same file, same owner, group and mode). If Claude changed that same answer in the
  meantime, the viewer asks before it overwrites.
- Claude Code's Edit tool refuses to write a file that changed since Claude last read it, so a save by the viewer
  between Claude's read and edit makes Claude read the file again.

## Moving an older table file over

`tools/questions/migrate.py <OPEN-QUESTIONS.md> <out folder>` turns a file with one table row per question into
segment files (one per `## Round <n>` heading). It checks that every question number appears exactly once and every
answer's text is kept, prints a count per segment, and leaves the old file in place.
