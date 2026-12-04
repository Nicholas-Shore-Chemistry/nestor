#!/usr/bin/env python3
"""nestor-questions: one open question at a time, with an answer box that saves into the file.

Format: docs/open-questions.md in the NestOr repository. The core (parse, splice, in-place save, drafts, state) needs
only the standard library; the window needs PyQt5 5.15.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional

VERSION = "1.0.0"
APP = "nestor-questions"
FIELDS = ("Question", "Assumption", "Affects", "Owner action")
STATUSES = ("open", "answered", "resolved", "partly", "dropped")

HEAD_RE = re.compile(r"^### (Q\d+) · (\S+)(.*)$")
BOUNDARY_RE = re.compile(r"^(#{1,3}(\s|$)|-{3,}\s*$)")
FIELD_RE = re.compile(r"^\*\*(Question|Assumption|Affects|Owner action):\*\*[ \t]?(.*)$")
ANSWER_RE = re.compile(r"^\*\*Answer:\*\*[ \t]?(.*)$")
NOTE_RE = re.compile(r"^\*\*[A-Z][^*\n]*\d{4}-\d{2}-\d{2}")
# An answer line that would end the block or open a note is saved with a leading backslash (and so is one that
# already starts with a backslash, so that loading can always drop exactly one).
ESCAPE_RE = re.compile(r"^(#{1,6}(\s|$)|-{3,}\s*$|\*\*[A-Z][^*\n]*\d{4}-\d{2}-\d{2}|\\)")


# ---------------------------------------------------------------------------------------------------------- parsing


@dataclass
class Block:
    q: str
    status: str
    fields: Dict[str, str]
    answer: str
    notes: str
    start: int  # byte offset of the "### Q" line
    end: int  # byte offset after the block (next heading, rule line or EOF)
    head_end: int  # end of the header line, without its line ending
    ans_start: int  # start of the replaceable answer region (the **Answer:** line, or the insertion point)
    ans_end: int
    has_marker: bool
    note_follows: bool
    status_rest: str = ""


def _strip_eol(line: bytes) -> bytes:
    if line.endswith(b"\r\n"):
        return line[:-2]
    if line.endswith(b"\n") or line.endswith(b"\r"):
        return line[:-1]
    return line


def _blank(s: str) -> bool:
    return not s.strip()


def _trim_lines(lines: List[str]) -> List[str]:
    while lines and _blank(lines[0]):
        lines = lines[1:]
    while lines and _blank(lines[-1]):
        lines = lines[:-1]
    return lines


def escape_answer(text: str) -> str:
    return "\n".join("\\" + l if ESCAPE_RE.match(l) else l for l in text.split("\n"))


def unescape_answer(text: str) -> str:
    return "\n".join(l[1:] if l.startswith("\\") else l for l in text.split("\n"))


def normalize_answer(text: str) -> str:
    """What gets saved: line endings as \n, trailing spaces off, blank lines at both ends dropped."""
    lines = [l.rstrip() for l in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    return "\n".join(_trim_lines(lines))


def parse(data: bytes) -> List[Block]:
    raw = data.splitlines(keepends=True)
    offs = [0]
    for l in raw:
        offs.append(offs[-1] + len(l))
    text = [_strip_eol(l).decode("utf-8", errors="replace") for l in raw]
    blocks: List[Block] = []
    i = 0
    n = len(raw)
    while i < n:
        m = HEAD_RE.match(text[i])
        if not m:
            i += 1
            continue
        s = i
        e = i + 1
        while e < n and not BOUNDARY_RE.match(text[e]):
            e += 1
        blocks.append(_parse_block(m, text, offs, s, e, len(_strip_eol(raw[s]))))
        i = e
    return blocks


def _parse_block(m, text, offs, s, e, head_len) -> Block:
    body_end = e
    while body_end > s + 1 and _blank(text[body_end - 1]):
        body_end -= 1
    fields: Dict[str, List[str]] = {}
    cur: Optional[str] = None
    marker = None
    note = None
    for j in range(s + 1, body_end):
        t = text[j]
        if marker is None:
            fm = FIELD_RE.match(t)
            if fm:
                cur = fm.group(1)
                fields[cur] = [fm.group(2)]
                continue
            if ANSWER_RE.match(t):
                marker = j
                continue
            if NOTE_RE.match(t) and _no_more_fields(text, j, body_end):
                note = j
                break
            if cur is not None:
                fields[cur].append(t)
        elif NOTE_RE.match(t):
            note = j
            break
    if marker is not None:
        a_end = note if note is not None else body_end
        first = ANSWER_RE.match(text[marker]).group(1)
        ans_lines = ([first] if first else []) + text[marker + 1 : a_end]
        ans_start = offs[marker]
    else:
        a_end = note if note is not None else body_end
        ans_lines = []
        ans_start = offs[a_end]
    answer = unescape_answer("\n".join(_trim_lines(ans_lines)))
    notes = "\n".join(_trim_lines(text[note:body_end])) if note is not None else ""
    return Block(
        q=m.group(1),
        status=m.group(2),
        status_rest=m.group(3),
        fields={k: "\n".join(_trim_lines(v)) for k, v in fields.items()},
        answer=answer,
        notes=notes,
        start=offs[s],
        end=offs[e],
        head_end=offs[s] + head_len,
        ans_start=ans_start,
        ans_end=offs[a_end],
        has_marker=marker is not None,
        note_follows=note is not None,
    )


def _no_more_fields(text, j, end) -> bool:
    return not any(FIELD_RE.match(text[k]) or ANSWER_RE.match(text[k]) for k in range(j, end))


def _eol(data: bytes) -> bytes:
    i = data.find(b"\n")
    return b"\r\n" if i > 0 and data[i - 1 : i] == b"\r" else b"\n"


def new_status(old: str, answer: str) -> str:
    if old == "open" and answer:
        return "answered"
    if old == "answered" and not answer:
        return "open"
    return old


def splice(data: bytes, block: Block, answer: str) -> bytes:
    """The file with only this block's answer region (and its status word) replaced."""
    eol = _eol(data)
    text = normalize_answer(answer)
    body = escape_answer(text).encode("utf-8") if text else b""
    rep = b"**Answer:**" + eol
    if body:
        rep += body.replace(b"\n", eol) + eol
    if block.note_follows:
        rep += eol
    a0, a1 = block.ans_start, block.ans_end
    if a1 == len(data) and not data.endswith((b"\n", b"\r")):
        rep = rep[: -len(eol)]
    if not block.has_marker and a0 == len(data) and data and not data.endswith((b"\n", b"\r")):
        rep = eol + rep
    status = new_status(block.status, text)
    head = data[block.start : block.head_end]
    if status != block.status:
        head = f"### {block.q} · {status}{block.status_rest}".encode("utf-8")
    return data[: block.start] + head + data[block.head_end : a0] + rep + data[a1:]


# ------------------------------------------------------------------------------------------------ files and saving


class Conflict(Exception):
    """The answer on disk changed since the box was filled, and differs from the typed text."""

    def __init__(self, current: str):
        super().__init__("answer changed on disk")
        self.current = current


class Gone(Exception):
    """The question is no longer in the file."""


class SaveError(Exception):
    """The write did not leave the expected bytes in the file."""


def write_in_place(path: str, data: bytes) -> None:
    """Overwrite the existing file: same inode, owner, group and mode. Never a temp file plus rename."""
    with open(path, "r+b") as f:
        f.write(data)
        f.truncate()
        f.flush()
        os.fsync(f.fileno())


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class QuestionsFile:
    def __init__(self, path: str):
        self.path = os.path.abspath(path)
        self.data = b""
        self.sha = ""
        self.blocks: List[Block] = []

    @property
    def name(self) -> str:
        return os.path.splitext(os.path.basename(self.path))[0]

    def load(self) -> bool:
        """Re-reads the file. True if its content differs from the last read (always True on the first)."""
        with open(self.path, "rb") as f:
            data = f.read()
        h = sha256(data)
        if h == self.sha:
            return False
        self.data, self.sha, self.blocks = data, h, parse(data)
        return True

    def find(self, q: str) -> Optional[Block]:
        return next((b for b in self.blocks if b.q == q), None)

    def title(self) -> str:
        for line in self.data.decode("utf-8", errors="replace").splitlines():
            if line.startswith("# "):
                return line[2:].strip()
        return self.name

    def save(self, q: str, text: str, base_answer: str, force: bool = False) -> bool:
        """Writes the answer of one question. False if the file already holds it. Raises Gone or Conflict."""
        self.load()
        b = self.find(q)
        if b is None:
            raise Gone(q)
        want = normalize_answer(text)
        if b.answer == want and new_status(b.status, want) == b.status:
            return False
        if not force and b.answer != want and b.answer != normalize_answer(base_answer):
            raise Conflict(b.answer)
        old = self.data
        new = splice(old, b, want)
        tail = len(old) - b.end
        if new[: b.start] != old[: b.start] or new[len(new) - tail :] != old[b.end :]:
            raise SaveError("splice touched bytes outside the block")
        write_in_place(self.path, new)
        self.load()
        nb = self.find(q)
        if nb is None or nb.answer != want:
            raise SaveError("the answer is not in the file after the write")
        return True


class Source:
    """What the viewer was opened on: a project folder, a questions folder or one file."""

    def __init__(self, arg: str):
        p = os.path.abspath(os.path.expanduser(arg))
        if not os.path.exists(p):
            raise FileNotFoundError(p)
        if os.path.isdir(p):
            qdir = os.path.join(p, "docs", "questions")
            single = os.path.join(p, "docs", "OPEN-QUESTIONS.md")
            if os.path.isdir(qdir):
                p = qdir
            elif os.path.isfile(single):
                p = single
        self.path = p

    def files(self) -> List[str]:
        if os.path.isfile(self.path):
            return [self.path]
        names = sorted(
            n for n in os.listdir(self.path) if n.lower().endswith(".md") and n.lower() != "readme.md"
        )
        return [os.path.join(self.path, n) for n in names if os.path.isfile(os.path.join(self.path, n))]


# ------------------------------------------------------------------------------------------- drafts, state, theme


def _xdg(var: str, default: str) -> str:
    return os.path.join(os.environ.get(var) or os.path.expanduser(default), APP)


def config_dir() -> str:
    return _xdg("XDG_CONFIG_HOME", "~/.config")


def state_dir() -> str:
    return _xdg("XDG_STATE_HOME", "~/.local/state")


def _read_json(path: str, default):
    try:
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, type(default)) else default
    except (OSError, ValueError):
        return default


def _write_json(path: str, value) -> None:
    """For the viewer's own files in the user's home (not the questions files): temp file plus rename."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(value, f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)


class Drafts:
    """Typed text not yet saved, so that a crash loses nothing. Keyed by file path and Q number."""

    def __init__(self):
        self.path = os.path.join(state_dir(), "drafts.json")
        self.items: Dict[str, dict] = _read_json(self.path, {})

    @staticmethod
    def key(path: str, q: str) -> str:
        return f"{os.path.abspath(path)}#{q}"

    def get(self, path: str, q: str) -> Optional[str]:
        v = self.items.get(self.key(path, q))
        return v.get("text") if isinstance(v, dict) else None

    def put(self, path: str, q: str, text: str) -> None:
        self.items[self.key(path, q)] = {"text": text, "at": int(time.time())}
        _write_json(self.path, self.items)

    def drop(self, path: str, q: str) -> None:
        if self.items.pop(self.key(path, q), None) is not None:
            _write_json(self.path, self.items)

    def all(self) -> Dict[tuple, str]:
        out = {}
        for k, v in self.items.items():
            p, _, q = k.rpartition("#")
            if isinstance(v, dict) and "text" in v:
                out[(p, q)] = v["text"]
        return out


# Core palette as named tokens. Body text, labels and notes keep a contrast of at least 7:1 on the page; an instance
# file ~/.config/nestor-questions/theme.json may override any token per theme, and font_pt.
CORE_THEMES: Dict[str, Dict[str, str]] = {
    "light": {
        "page": "#ffffff", "text": "#111111", "label": "#1d3f87", "notes": "#383838", "muted": "#444444",
        "box": "#fbfbf6", "box_border": "#555555", "focus": "#0b5cd6", "rule": "#9a9a9a", "warn": "#8a1c00",
        "chip_open": "#ffd866", "chip_text_open": "#1a1300",
        "chip_answered": "#1f56b8", "chip_text_answered": "#ffffff",
        "chip_resolved": "#1e6b24", "chip_text_resolved": "#ffffff",
        "chip_partly": "#8f4a00", "chip_text_partly": "#ffffff",
        "chip_dropped": "#c4c4c4", "chip_text_dropped": "#111111",
    },
    "dark": {
        "page": "#111418", "text": "#eceff4", "label": "#9cc7ff", "notes": "#c9d1d9", "muted": "#c0c7cf",
        "box": "#181c22", "box_border": "#8a96a3", "focus": "#ffd34d", "rule": "#4a525c", "warn": "#ffb59e",
        "chip_open": "#ffd34d", "chip_text_open": "#1a1300",
        "chip_answered": "#6aa6ff", "chip_text_answered": "#0a0f1a",
        "chip_resolved": "#6fcf7a", "chip_text_resolved": "#08160a",
        "chip_partly": "#ffab5c", "chip_text_partly": "#1a0d00",
        "chip_dropped": "#5a6270", "chip_text_dropped": "#ffffff",
    },
}


def _instance_theme() -> dict:
    return _read_json(os.path.join(config_dir(), "theme.json"), {})


def theme_tokens(name: str) -> Dict[str, str]:
    tok = dict(CORE_THEMES.get(name, CORE_THEMES["light"]))
    over = _instance_theme().get(name)
    if isinstance(over, dict):
        tok.update({k: v for k, v in over.items() if isinstance(v, str)})
    return tok


def instance_font_pt() -> int:
    v = _instance_theme().get("font_pt")
    return int(v) if isinstance(v, (int, float)) and 6 <= v <= 48 else 12


def _lum(hex_colour: str) -> float:
    h = hex_colour.lstrip("#")
    rgb = [int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def contrast(a: str, b: str) -> float:
    la, lb = sorted((_lum(a), _lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


class State:
    """Window size, theme, font size, last source and last position per source, of the user running the viewer."""

    def __init__(self):
        self.path = os.path.join(config_dir(), "state.json")
        self.data = _read_json(self.path, {})

    def get(self, key: str):
        defaults = {"theme": "light", "font_pt": instance_font_pt(), "positions": {}, "last": None,
                    "geometry": None, "unanswered_only": False}
        return self.data.get(key, defaults.get(key))

    def set(self, key: str, value) -> None:
        self.data[key] = value

    def save(self) -> None:
        try:
            _write_json(self.path, self.data)
        except OSError:
            pass
