#!/usr/bin/env python3
"""One-off: an open-questions file with one table row per question -> segment files with one block per question.

    migrate.py <OPEN-QUESTIONS.md> <out folder>

Rows before the first "## Round <n>" heading go to R01; each such heading starts a new segment. The old file is read
only. Nothing is written unless the check passes: every question number appears exactly once, and every answer and
note reads back unchanged through the viewer's own parser. Existing files in the out folder are never overwritten.
"""
from __future__ import annotations

import importlib.util
import os
import re
import sys
from dataclasses import dataclass, field
from typing import Dict, List, Optional


def _viewer():
    name = "nestor_questions"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(
        name, os.path.join(os.path.dirname(os.path.abspath(__file__)), "nestor-questions.py"))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


nq = _viewer()

ROUND_RE = re.compile(r"^## Round (\d+)\s*(?:\(([^)]*)\))?\s*:?\s*(.*?)\s*$")
HEADING_RE = re.compile(r"^#{1,6}\s")
SEP_RE = re.compile(r"^(?=.*\|)(?=.*---)[\s|:-]+$")
ROW_Q_RE = re.compile(r"^\|\s*(Q\d+)\b(.*)$")
NOTE_LEAD_RE = re.compile(r"^\*\*(Resolved|Partly)", re.I)
# a rulings list item: "- **Q124.** Confirmed: …", "- **Q120 to Q123.** …", "- **Q158 confirmed.** …"
RULING_RE = re.compile(r"^- \*\*(Q\d+)(?:\s+to\s+(Q\d+))?\b[^*\n]*\*\*")

COLUMNS = {
    "num": ("#", "q", "no", "nr", "no."),
    "Question": ("question",),
    "Assumption": ("assumption", "assumption taken"),
    "Affects": ("affects", "depends on it", "depends on"),
    "Owner action": ("owner action",),
    "Answer": ("answer", "owner response", "owner reaction", "response"),
}

README = """# Open questions

One file per round or build segment; one block per question. The format, the status words and the save rules are in
`docs/open-questions.md` of the NestOr repository. In short:

```markdown
### Q192 · open
**Question:** …
**Assumption:** …
**Affects:** …
**Owner action:** …
**Answer:**
free text, until the next heading or `---` line

**Resolved 2026-11-22:** a note by Claude, after the answer
```

Find a question with a search for `^### Q192 ` in this folder; list what waits for Claude with `· answered`.
Answer with `nestor-questions <project folder>`, or in any editor.
"""


@dataclass
class Question:
    q: str
    status: str
    fields: Dict[str, str]
    answer: str = ""
    notes: str = ""


@dataclass
class Segment:
    num: int
    name: str
    date: str = ""
    intro: List[str] = field(default_factory=list)
    blocks: List[Question] = field(default_factory=list)

    @property
    def filename(self) -> str:
        return f"R{self.num:02d}-{slug(self.name)}.md"

    @property
    def title(self) -> str:
        return f"# R{self.num:02d} — {self.name}" + (f" ({self.date})" if self.date else "")


def slug(text: str, limit: int = 40) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if len(s) > limit:
        s = s[:limit].rsplit("-", 1)[0]
    return s or "questions"


def cells(line: str) -> List[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    return [c.strip() for c in re.split(r"(?<!\\)\|", s)]


def column_map(header: List[str]) -> Optional[Dict[str, int]]:
    """Column index per field, or None if this table holds no questions."""
    m: Dict[str, int] = {}
    for i, h in enumerate(header):
        key = h.strip().lower().strip("*")
        for name, names in COLUMNS.items():
            if key in names and name not in m:
                m[name] = i
    return m if "Question" in m and "num" in m else None


def split_row(c: List[str], cols: Dict[str, int]):
    """Field cells by name, and the answer. Cells past the header's last column are the answer too: owners often
    typed their answer into an extra cell of a table that had no answer column."""
    get = lambda i: c[i] if i < len(c) else ""
    fields = {k: get(cols[k]) if k in cols else "" for k in ("num",) + tuple(nq.FIELDS)}
    last = max(cols.values())
    parts = [get(cols["Answer"])] if "Answer" in cols else []
    parts += c[last + 1 :]
    return fields, " | ".join(p for p in parts if p)


def _status(num_cell: str, answer: str) -> str:
    up = num_cell.upper()
    if "PARTLY" in up:
        return "partly"
    if "RESOLVED" in up:
        return "resolved"
    if "DROPPED" in up:
        return "dropped"
    return "answered" if answer else "open"


def _trim(lines: List[str]) -> List[str]:
    while lines and not lines[0].strip():
        lines = lines[1:]
    while lines and not lines[-1].strip():
        lines = lines[:-1]
    return lines


def _is_note(line: str) -> bool:
    return bool(NOTE_LEAD_RE.match(line) or nq.NOTE_RE.match(line))


def migrate(text: str) -> List[Segment]:
    lines = text.replace("\r\n", "\n").split("\n")
    first = next((l[2:].strip() for l in lines if l.startswith("# ")), "Open questions")
    segs = [Segment(1, first)]
    cols: Optional[Dict[str, int]] = None  # set while inside a question table
    cur: Optional[Question] = None
    under: List[str] = []  # lines directly under the current row

    def flush():
        nonlocal cur, under
        if cur is not None:
            ans, notes, in_note = [], [], False
            for l in under:
                if _is_note(l):
                    in_note = True
                elif not l.strip():
                    in_note = False
                (notes if in_note else ans).append(l)
            extra = "\n".join(_trim(ans))
            cur.answer = "\n".join(x for x in (cur.answer, extra) if x)
            cur.notes = "\n".join(_trim([l for l in notes if l.strip()]))
            cur.status = _status(cur.status, nq.normalize_answer(cur.answer))
            segs[-1].blocks.append(cur)
        cur, under = None, []

    i = 0
    while i < len(lines):
        line = lines[i]
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        rm = ROUND_RE.match(line)
        if rm:
            flush()
            cols = None
            segs.append(Segment(int(rm.group(1)), rm.group(3) or f"round {rm.group(1)}", rm.group(2) or ""))
        elif line.startswith("# ") and len(segs) == 1 and not segs[0].intro and not segs[0].blocks:
            pass  # the file's own title becomes R01's title
        elif HEADING_RE.match(line) or re.match(r"^-{3,}\s*$", line):
            flush()
            cols = None
            segs[-1].intro.append(line)
        elif line.startswith("|") and SEP_RE.match(nxt) and not SEP_RE.match(line):
            flush()
            cols = column_map(cells(line))
            if cols is None:
                segs[-1].intro += [line, nxt]
            i += 1  # the separator line goes with its header
        elif RULING_RE.match(line):
            flush()
            segs[-1].intro.append(line)
        elif line.startswith("|"):
            flush()
            m = ROW_Q_RE.match(line)
            if cols is not None and m:
                fields, answer = split_row(cells(line), cols)
                cur = Question(m.group(1), fields.pop("num"), fields, answer)
            else:
                segs[-1].intro.append(line)
        elif cur is not None:
            under.append(line)
        else:
            segs[-1].intro.append(line)
        i += 1
    flush()
    _rulings_to_answers(segs)
    return segs


def _rulings_to_answers(segs: List[Segment]) -> None:
    """Move rulings list items out of the intros into the answers of the questions they name. Owners often answered
    a round in a "rulings" list under the table instead of in the rows. An item whose question is not in the file
    stays in the intro."""
    blocks = {b.q: b for s in segs for b in s.blocks}
    for seg in segs:
        kept: List[str] = []
        lines, i = seg.intro, 0
        while i < len(lines):
            m = RULING_RE.match(lines[i])
            if not m:
                kept.append(lines[i])
                i += 1
                continue
            j = i + 1
            while j < len(lines) and lines[j].strip() and lines[j][:1] in (" ", "\t"):
                j += 1
            item = lines[i:j]
            a = int(m.group(1)[1:])
            b = int(m.group(2)[1:]) if m.group(2) else a
            targets = [blocks.get(f"Q{n:02d}") or blocks.get(f"Q{n}") for n in range(a, b + 1)]
            if not targets or b < a or any(t is None for t in targets):
                kept += item
            else:
                text = "\n".join([item[0][2:]] + [re.sub(r"^ {1,2}", "", l) for l in item[1:]])
                for t in targets:
                    t.answer = "\n\n".join(x for x in (t.answer, text) if x)
                    if t.status == "open":
                        t.status = "answered"
            i = j
        seg.intro = kept


def render(seg: Segment) -> str:
    out = [seg.title, ""]
    intro = _trim(list(seg.intro))
    if intro:
        out += intro + [""]
    for b in seg.blocks:
        out.append(f"### {b.q} · {b.status}")
        out += [f"**{k}:** {b.fields.get(k, '')}".rstrip() for k in nq.FIELDS]
        out.append("**Answer:**")
        ans = nq.normalize_answer(b.answer)
        if ans:
            out.append(nq.escape_answer(ans))
        if b.notes:
            out += ["", b.notes]
        out.append("")
    return "\n".join(out).rstrip("\n") + "\n"


def _old_questions(text: str):
    """Question numbers of the old file's question rows (rows of tables with a Question column), and the pieces of
    answer text each row carries: its answer cell and every non-blank line under it, read without migrate()."""
    found, pieces, cols, q = [], [], None, None
    lines = text.replace("\r\n", "\n").split("\n")
    for i, line in enumerate(lines):
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        if HEADING_RE.match(line) or re.match(r"^-{3,}\s*$", line):
            cols, q = None, None
        elif line.startswith("|") and SEP_RE.match(nxt) and not SEP_RE.match(line):
            cols, q = column_map(cells(line)), None
        elif line.startswith("|"):
            q = None
            m = ROW_Q_RE.match(line)
            if cols is not None and m:
                q = m.group(1)
                found.append(q)
                pieces += [(q, c) for c in cells(line)[1:] if c]
        elif q is not None and line.strip():
            pieces.append((q, line))
    return found, pieces


def check(text: str, segs: List[Segment]) -> List[str]:
    problems = []
    old, pieces = _old_questions(text)
    seen: Dict[str, int] = {}
    for s in segs:
        parsed = {b.q: b for b in nq.parse(render(s).encode("utf-8"))}
        for b in s.blocks:
            seen[b.q] = seen.get(b.q, 0) + 1
            p = parsed.get(b.q)
            if p is None:
                problems.append(f"{b.q}: block not found in {s.filename}")
                continue
            if p.answer != nq.normalize_answer(b.answer):
                problems.append(f"{b.q}: answer does not read back unchanged")
            if p.notes != b.notes:
                problems.append(f"{b.q}: notes do not read back unchanged")
        if len(parsed) != len(s.blocks):
            problems.append(f"{s.filename}: {len(parsed)} blocks parsed, {len(s.blocks)} written")
    for q in sorted(set(old), key=lambda x: int(x[1:])):
        if old.count(q) != 1 or seen.get(q) != 1:
            problems.append(f"{q}: {old.count(q)} row(s) in the old file, {seen.get(q, 0)} block(s) in the output")
    # the answers as the old file holds them, compared with whitespace folded
    fold = lambda s: re.sub(r"\s+", " ", s).strip()
    out_all = fold("\n".join(render(s) for s in segs).replace("\n\\", "\n"))
    for q, piece in pieces:
        if fold(piece) and fold(piece) not in out_all:
            problems.append(f"{q}: answer text not found in the output: {piece[:60]}")
    return problems


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 2 or argv[0] in ("-h", "--help"):
        print(__doc__.strip())
        return 0 if argv and argv[0] in ("-h", "--help") else 2
    src, out = argv
    with open(src, encoding="utf-8") as f:
        text = f.read()
    segs = migrate(text)
    problems = check(text, segs)
    if problems:
        print("Check failed, nothing written:")
        for p in problems:
            print("  " + p)
        return 1
    names = [s.filename for s in segs] + ["README.md"]
    clash = [n for n in names[:-1] if os.path.exists(os.path.join(out, n))]
    if clash:
        print(f"Not overwriting existing files in {out}: {', '.join(clash)}")
        return 1
    os.makedirs(out, exist_ok=True)
    for s in segs:
        with open(os.path.join(out, s.filename), "x", encoding="utf-8", newline="\n") as f:
            f.write(render(s))
    readme = os.path.join(out, "README.md")
    if not os.path.exists(readme):
        with open(readme, "x", encoding="utf-8", newline="\n") as f:
            f.write(README)
    total = 0
    for s in segs:
        print(f"{s.filename}: {len(s.blocks)}")
        total += len(s.blocks)
    print(f"{total} questions in {len(segs)} segments, written to {out}. The old file is unchanged.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
