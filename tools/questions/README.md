# nestor-questions

A window that shows the open questions of a project one at a time, with an answer box under each. The answer is
saved into the questions file itself, so Claude finds it there. Made for working through a round of 20 or more
questions in one go, while a NestOr run may be writing to the same files. The file format is described in
[docs/open-questions.md](../../docs/open-questions.md).

## Prerequisites

- A Linux desktop with an X11 or Wayland session. Tested on Ubuntu 24.04 with KDE Plasma 5.
- Python 3.9 or newer.
- PyQt5 5.15 (Qt 5.15; the viewer needs Qt 5.14 or newer for its markdown rendering).
- Read and write access to the questions files for the user who runs the viewer. If Claude runs as a separate,
  sandboxed user, give your desktop user group write access to the project's files; the viewer saves in place, so
  owner, group and mode stay as they are.

| Distribution | Packages |
| --- | --- |
| Debian, Ubuntu | `python3 python3-pyqt5` |
| Fedora | `python3 python3-qt5` |
| Arch | `python python-pyqt5` |
| openSUSE | `python3 python3-qt5` |

## Install

Run as your desktop user, never as root:

```
bash tools/questions/install.sh --check     # report only, changes nothing
bash tools/questions/install.sh             # install
```

What `install.sh` does:

1. Checks each prerequisite and prints what it found, with versions.
2. If something is missing, it names your package manager's command (with `sudo`) and asks
   `Install these now? [y/N]`. Only `y` runs it. Otherwise it prints the command for you to run yourself.
3. As a fallback, it offers a private venv in `~/.local/share/nestor-questions/venv` with `pip install PyQt5` (again
   only after `y`). No global pip, no `--break-system-packages`. The installed viewer then uses that venv's Python.
4. Installs the viewer to `~/.local/bin/nestor-questions` and the menu entry "NestOr questions" to
   `~/.local/share/applications/`. It warns if `~/.local/bin` is not on your `PATH`.

A second run with everything present only installs the two files again. `--uninstall` removes them and, after asking,
the venv; it keeps your settings in `~/.config/nestor-questions/` unless you add `--purge`.

## Use

```
nestor-questions ~/projects/my-project        # a project folder: uses docs/questions/ or docs/OPEN-QUESTIONS.md
nestor-questions ~/projects/my-project/docs/questions
nestor-questions                              # the last one used (the menu entry does this)
```

- The segment selector lists every `.md` file of the questions folder except `README.md`. The bar below it has one
  chip per question: yellow open, blue answered, green resolved, orange partly, grey dropped. Click a chip to jump.
- "Unanswered only" hides questions that have an answer or are resolved or dropped.
- Type the answer as plain text. Markdown is fine; it is shown formatted the next time the file is rendered elsewhere.

| Key | Does |
| --- | --- |
| `Alt+Left`, `Alt+Right` | previous, next question (saves first) |
| `Ctrl+S` | save now |
| `Ctrl++`, `Ctrl+-`, `Ctrl+0` | larger, smaller, default font size |
| `Ctrl+T` | light or dark theme |
| `Ctrl+PgUp`, `Ctrl+PgDown` | previous, next segment |

Window size, theme, font size and the last question per project are kept in `~/.config/nestor-questions/state.json`.
To change colours or the default font size, put a `theme.json` beside it, for example
`{"font_pt": 14, "dark": {"page": "#000000"}}`. Its keys override the built-in tokens (`page`, `text`, `label`,
`notes`, `box`, `focus`, `chip_open` and so on, see `CORE_THEMES` in the script).

## How saving works

- The answer is saved when you move to another question or segment, on `Ctrl+S`, and when you close the window.
- Before every navigation and every save, the viewer reads the file again and compares its SHA-256 with the last
  read. If the file changed, it reloads, finds your question by its number, keeps what you typed, and says
  "file changed on disk, reloaded". While the window is open it also notices changes on its own.
- A save takes the file as it is on disk now, replaces only the answer of that one question and its status word
  (`open` becomes `answered`), checks that every other byte is unchanged, and writes the same file in place: no temp
  file, no rename, so owner, group and mode stay as they were. It then reads the file again to confirm the answer.
- If the answer of that same question changed on disk since you started typing, the viewer asks before it
  overwrites it. If the question is gone from the file, your text is kept as a draft and shown as unsaved.
- Two seconds after you stop typing, the text is written to `~/.local/state/nestor-questions/drafts.json`. After a
  crash, the next start offers the drafts back.
- Line endings and the final newline of the file are kept as found. Files are read and written as UTF-8.
- An answer line that starts like a heading (`#`), a rule line (`---`) or a dated note (`**Resolved 2026-…`) is saved
  with a leading `\`, so it stays part of the answer.

## Moving an older file over

For a file with one table row per question, `migrate.py` writes one segment file per `## Round <n>` heading:

```
python3 tools/questions/migrate.py docs/OPEN-QUESTIONS.md docs/questions
```

It writes nothing unless every question number appears exactly once and every answer reads back unchanged. Other
material (fact tables, rulings, prose) goes into the intro of its segment. It never overwrites a file and leaves the
old file as it is; delete or rename that yourself.

## Limits

- Linux only in this version. Nothing in it is Linux-specific beyond the install script, but nothing else is tested.
- The viewer edits answers only. Question, assumption, affects, owner action and Claude's notes are read-only.
- Between the viewer's last read and its write there is a window of a few milliseconds without a lock. Claude Code's
  Edit tool refuses to write a file that changed since Claude read it, which covers the other direction.
