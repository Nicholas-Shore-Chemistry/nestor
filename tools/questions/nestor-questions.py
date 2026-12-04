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
        "box": "#fbfbf6", "code_bg": "#e9e9e2", "box_border": "#555555", "focus": "#0b5cd6", "rule": "#9a9a9a", "warn": "#8a1c00",
        "chip_open": "#ffd866", "chip_text_open": "#1a1300",
        "chip_answered": "#1f56b8", "chip_text_answered": "#ffffff",
        "chip_resolved": "#1e6b24", "chip_text_resolved": "#ffffff",
        "chip_partly": "#8f4a00", "chip_text_partly": "#ffffff",
        "chip_dropped": "#c4c4c4", "chip_text_dropped": "#111111",
    },
    "dark": {
        "page": "#111418", "text": "#eceff4", "label": "#9cc7ff", "notes": "#c9d1d9", "muted": "#c0c7cf",
        "box": "#181c22", "code_bg": "#2a313b", "box_border": "#8a96a3", "focus": "#ffd34d", "rule": "#4a525c", "warn": "#ffb59e",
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


def unanswered(b: Block) -> bool:
    return not b.answer and b.status not in ("resolved", "dropped")


# ------------------------------------------------------------------------------------------------------------ window

try:
    from PyQt5 import QtCore, QtGui, QtWidgets

    HAVE_QT = True
except ImportError:  # the core above still works, for tests and migrate.py
    HAVE_QT = False

FIELD_LABELS = (("Question", "Question"), ("Assumption", "Assumption"), ("Affects", "Affects"),
                ("Owner action", "Owner action"))

if HAVE_QT:

    def md_to_html(text: str, code_bg: str = "") -> str:
        """Markdown of one field as an HTML fragment (Qt's own renderer: wraps, no side scroll)."""
        doc = QtGui.QTextDocument()
        doc.setMarkdown(text, QtGui.QTextDocument.MarkdownDialectGitHub)
        # Qt marks code spans as fixed pitch, which toHtml() does not export: give them a family and a tint.
        fixed = QtGui.QFontDatabase.systemFont(QtGui.QFontDatabase.FixedFont)
        mono = fixed.family() if QtGui.QFontInfo(fixed).fixedPitch() else "monospace"
        blk = doc.begin()
        while blk.isValid():
            it = blk.begin()
            while not it.atEnd():
                frag = it.fragment()
                if frag.isValid() and frag.charFormat().fontFixedPitch():
                    cur = QtGui.QTextCursor(doc)
                    cur.setPosition(frag.position())
                    cur.setPosition(frag.position() + frag.length(), QtGui.QTextCursor.KeepAnchor)
                    fmt = QtGui.QTextCharFormat()
                    fmt.setFontFamily(mono)
                    if code_bg:
                        fmt.setBackground(QtGui.QColor(code_bg))
                    cur.mergeCharFormat(fmt)
                it += 1
            blk = blk.next()
        html = doc.toHtml()
        m = re.search(r"<body[^>]*>(.*)</body>", html, re.S)
        return m.group(1) if m else html

    class FlowLayout(QtWidgets.QLayout):
        """Lays the chips out left to right and wraps them into rows."""

        def __init__(self, parent=None, spacing=4):
            super().__init__(parent)
            self._items = []
            self.setSpacing(spacing)
            self.setContentsMargins(0, 0, 0, 0)

        def addItem(self, item):
            self._items.append(item)

        def count(self):
            return len(self._items)

        def itemAt(self, i):
            return self._items[i] if 0 <= i < len(self._items) else None

        def takeAt(self, i):
            return self._items.pop(i) if 0 <= i < len(self._items) else None

        def expandingDirections(self):
            return QtCore.Qt.Orientations(0)

        def hasHeightForWidth(self):
            return True

        def heightForWidth(self, w):
            return self._place(QtCore.QRect(0, 0, w, 0), dry=True)

        def setGeometry(self, rect):
            super().setGeometry(rect)
            self._place(rect, dry=False)

        def sizeHint(self):
            return self.minimumSize()

        def minimumSize(self):
            s = QtCore.QSize()
            for it in self._items:
                s = s.expandedTo(it.minimumSize())
            return s

        def _place(self, rect, dry):
            x, y, row_h = rect.x(), rect.y(), 0
            sp = self.spacing()
            for it in self._items:
                hint = it.sizeHint()
                if x + hint.width() > rect.right() + 1 and row_h > 0:
                    x, y, row_h = rect.x(), y + row_h + sp, 0
                if not dry:
                    it.setGeometry(QtCore.QRect(QtCore.QPoint(x, y), hint))
                x += hint.width() + sp
                row_h = max(row_h, hint.height())
            return y + row_h - rect.y()

    class MainWindow(QtWidgets.QMainWindow):
        DRAFT_PAUSE_MS = 2000

        def __init__(self, source: Optional[Source], state: State, drafts: Drafts):
            super().__init__()
            self.state, self.drafts = state, drafts
            self.source: Optional[Source] = None
            self.seg: Optional[QuestionsFile] = None
            self.q: Optional[str] = None
            self.base_answer = ""
            self.gone = False
            self.pending: Dict[tuple, str] = {}
            self._filling = False
            self.theme = state.get("theme") if state.get("theme") in CORE_THEMES else "light"
            self.font_pt = int(state.get("font_pt") or 12)
            self.watcher = QtCore.QFileSystemWatcher(self)
            self.watcher.fileChanged.connect(self._on_disk_signal)
            self.draft_timer = QtCore.QTimer(self, singleShot=True, interval=self.DRAFT_PAUSE_MS)
            self.draft_timer.timeout.connect(self.write_draft)
            self._build()
            self._keys()
            self.apply_theme()
            geo = state.get("geometry")
            if geo:
                self.restoreGeometry(QtCore.QByteArray.fromBase64(geo.encode()))
            else:
                self.resize(1100, 820)
            if source is not None:
                self.open_source(source)

        # ------------------------------------------------------------------ widgets

        def _build(self):
            central = QtWidgets.QWidget(objectName="central")
            self.setCentralWidget(central)
            v = QtWidgets.QVBoxLayout(central)
            v.setContentsMargins(14, 10, 14, 10)

            top = QtWidgets.QHBoxLayout()
            top.addWidget(QtWidgets.QLabel("Segment"))
            self.seg_box = QtWidgets.QComboBox()
            self.seg_box.setSizeAdjustPolicy(QtWidgets.QComboBox.AdjustToContents)
            self.seg_box.activated.connect(self._on_segment_picked)
            top.addWidget(self.seg_box)
            top.addStretch(1)
            self.filter_box = QtWidgets.QCheckBox("Unanswered only")
            self.filter_box.setChecked(bool(self.state.get("unanswered_only")))
            self.filter_box.toggled.connect(self._on_filter)
            top.addWidget(self.filter_box)
            self.theme_btn = QtWidgets.QPushButton()
            self.theme_btn.setToolTip("Light or dark theme (Ctrl+T)")
            self.theme_btn.clicked.connect(self.toggle_theme)
            top.addWidget(self.theme_btn)
            self.open_btn = QtWidgets.QPushButton("Open folder…")
            self.open_btn.clicked.connect(self.pick_folder)
            top.addWidget(self.open_btn)
            v.addLayout(top)

            self.chip_area = QtWidgets.QScrollArea(widgetResizable=True)
            self.chip_area.setFrameShape(QtWidgets.QFrame.NoFrame)
            self.chip_area.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            self.chip_host = QtWidgets.QWidget(objectName="chips")
            self.chip_flow = FlowLayout(self.chip_host)
            self.chip_area.setWidget(self.chip_host)
            v.addWidget(self.chip_area)

            nav = QtWidgets.QHBoxLayout()
            self.prev_btn = QtWidgets.QPushButton("◀")
            self.prev_btn.setToolTip("Previous question (Alt+Left)")
            self.prev_btn.clicked.connect(lambda: self.step(-1))
            self.next_btn = QtWidgets.QPushButton("▶")
            self.next_btn.setToolTip("Next question (Alt+Right)")
            self.next_btn.clicked.connect(lambda: self.step(1))
            self.head = QtWidgets.QLabel(objectName="head")
            self.counter = QtWidgets.QLabel(objectName="muted")
            nav.addWidget(self.prev_btn)
            nav.addSpacing(8)
            nav.addWidget(self.head)
            nav.addStretch(1)
            nav.addWidget(self.counter)
            nav.addSpacing(8)
            nav.addWidget(self.next_btn)
            v.addLayout(nav)

            split = QtWidgets.QSplitter(QtCore.Qt.Vertical)
            self.fields = QtWidgets.QTextBrowser(objectName="fields")
            self.fields.setOpenExternalLinks(True)
            self.fields.setLineWrapMode(QtWidgets.QTextEdit.WidgetWidth)
            self.fields.setHorizontalScrollBarPolicy(QtCore.Qt.ScrollBarAlwaysOff)
            split.addWidget(self.fields)
            ans = QtWidgets.QWidget()
            al = QtWidgets.QVBoxLayout(ans)
            al.setContentsMargins(0, 6, 0, 0)
            lab = QtWidgets.QLabel("Answer", objectName="label")
            al.addWidget(lab)
            self.box = QtWidgets.QPlainTextEdit(objectName="answer")
            self.box.setTabChangesFocus(True)
            self.box.textChanged.connect(self._on_typed)
            lab.setBuddy(self.box)
            al.addWidget(self.box)
            split.addWidget(ans)
            split.setStretchFactor(0, 3)
            split.setStretchFactor(1, 2)
            v.addWidget(split, 1)

            bottom = QtWidgets.QHBoxLayout()
            self.status = QtWidgets.QLabel(objectName="muted")
            self.status.setWordWrap(True)
            self.status.setText("Alt+← / Alt+→ to move · the answer is saved when you move on, on Ctrl+S and on close")
            bottom.addWidget(self.status, 1)
            self.save_btn = QtWidgets.QPushButton("Save  Ctrl+S")
            self.save_btn.clicked.connect(self.save_now)
            bottom.addWidget(self.save_btn)
            v.addLayout(bottom)

        def _keys(self):
            def key(seq, fn):
                sc = QtWidgets.QShortcut(QtGui.QKeySequence(seq), self)
                sc.setContext(QtCore.Qt.WindowShortcut)
                sc.activated.connect(fn)

            key("Alt+Left", lambda: self.step(-1))
            key("Alt+Right", lambda: self.step(1))
            key("Ctrl+S", self.save_now)
            key(QtGui.QKeySequence.ZoomIn, lambda: self.zoom(1))
            key("Ctrl+=", lambda: self.zoom(1))
            key(QtGui.QKeySequence.ZoomOut, lambda: self.zoom(-1))
            key("Ctrl+0", lambda: self.zoom(0))
            key("Ctrl+T", self.toggle_theme)
            key("Ctrl+PgUp", lambda: self.step_segment(-1))
            key("Ctrl+PgDown", lambda: self.step_segment(1))

        # ------------------------------------------------------------------ theme and size

        def apply_theme(self):
            t = theme_tokens(self.theme)
            self.tok = t
            pt = self.font_pt
            self.setStyleSheet(f"""
                * {{ font-size: {pt}pt; }}
                QMainWindow, QWidget#central, QWidget#chips, QScrollArea, QSplitter {{
                    background: {t['page']}; color: {t['text']}; }}
                QLabel {{ color: {t['text']}; background: transparent; }}
                QLabel#muted {{ color: {t['muted']}; }}
                QLabel#label {{ color: {t['label']}; font-weight: bold; }}
                QLabel#head {{ font-size: {round(pt * 1.45)}pt; font-weight: bold; }}
                QTextBrowser#fields {{ background: {t['page']}; color: {t['text']}; border: none;
                    border-top: 1px solid {t['rule']}; border-bottom: 1px solid {t['rule']}; }}
                QPlainTextEdit#answer {{ background: {t['box']}; color: {t['text']};
                    border: 2px solid {t['box_border']}; border-radius: 4px; padding: 6px;
                    selection-background-color: {t['focus']}; selection-color: {t['page']}; }}
                QPlainTextEdit#answer:focus {{ border-color: {t['focus']}; }}
                QPushButton, QComboBox {{ background: {t['box']}; color: {t['text']};
                    border: 1px solid {t['box_border']}; border-radius: 4px; padding: 4px 10px; }}
                QPushButton:focus, QComboBox:focus, QCheckBox:focus {{ border: 2px solid {t['focus']}; }}
                QPushButton:disabled {{ color: {t['rule']}; }}
                QComboBox QAbstractItemView {{ background: {t['box']}; color: {t['text']};
                    selection-background-color: {t['focus']}; selection-color: {t['page']}; }}
                QCheckBox {{ color: {t['text']}; }}
                QToolTip {{ background: {t['box']}; color: {t['text']}; border: 1px solid {t['box_border']}; }}
            """)
            self.fields.document().setDefaultFont(QtGui.QFont(self.font().family(), pt))
            self.theme_btn.setText("☾ Dark" if self.theme == "light" else "☀ Light")
            self.render_chips()
            self.render_fields()

        def toggle_theme(self):
            self.theme = "dark" if self.theme == "light" else "light"
            self.apply_theme()

        def zoom(self, d):
            self.font_pt = instance_font_pt() if d == 0 else max(8, min(32, self.font_pt + d))
            self.apply_theme()

        # ------------------------------------------------------------------ opening

        def open_source(self, source: Source):
            self.source = source
            files = source.files()
            self._fill_segments(files)
            pos = (self.state.get("positions") or {}).get(source.path, {})
            seg = pos.get("segment") if pos.get("segment") in files else (files[0] if files else None)
            self.offer_drafts(files)
            if seg:
                self._show_segment(seg, pos.get("q"))
            else:
                self.seg, self.q = None, None
                self.render_all()
                self.set_status(f"No questions files in {source.path}")

        def _fill_segments(self, files):
            cur = self.seg.path if self.seg else None
            self.seg_box.clear()
            for p in files:
                self.seg_box.addItem(os.path.splitext(os.path.basename(p))[0], p)
            if cur in files:
                self.seg_box.setCurrentIndex(files.index(cur))

        def offer_drafts(self, files):
            found = {}
            for (p, q), text in self.drafts.all().items():
                if p not in files:
                    continue
                qf = QuestionsFile(p)
                try:
                    qf.load()
                except OSError:
                    continue
                b = qf.find(q)
                if b is None or b.answer != normalize_answer(text):
                    found[(p, q)] = text
                else:
                    self.drafts.drop(p, q)
            if found and self.ask_restore(found):
                self.pending.update(found)
            else:
                for p, q in found:
                    self.drafts.drop(p, q)

        def pick_folder(self):
            if not self.commit_current():
                return
            d = QtWidgets.QFileDialog.getExistingDirectory(self, "Open a project or questions folder",
                                                           self.source.path if self.source else os.path.expanduser("~"))
            if d:
                try:
                    self.open_source(Source(d))
                except FileNotFoundError as e:
                    self.set_status(f"Not found: {e}")

        # ------------------------------------------------------------------ dialogs (tests replace these)

        def ask_restore(self, found) -> bool:
            qs = ", ".join(q for _, q in sorted(found))
            r = QtWidgets.QMessageBox.question(
                self, APP, f"Unsaved answers from an earlier session were found for {qs}.\n\nPut them back in the "
                "answer box? They are saved when you move on or press Ctrl+S.",
                QtWidgets.QMessageBox.Yes | QtWidgets.QMessageBox.No, QtWidgets.QMessageBox.Yes)
            return r == QtWidgets.QMessageBox.Yes

        def ask_conflict(self, q, current) -> str:
            box = QtWidgets.QMessageBox(self)
            box.setWindowTitle(APP)
            box.setIcon(QtWidgets.QMessageBox.Warning)
            box.setText(f"The answer to {q} was changed on disk while you typed (by Claude or another editor).")
            box.setInformativeText("Overwrite it with your text, or cancel and look first? Your text stays in "
                                   "the box either way.")
            box.setDetailedText(f"On disk now:\n\n{current}")
            ow = box.addButton("Overwrite", QtWidgets.QMessageBox.DestructiveRole)
            box.addButton(QtWidgets.QMessageBox.Cancel)
            box.exec_()
            return "overwrite" if box.clickedButton() is ow else "cancel"

        def ask_leave_gone(self, q) -> bool:
            r = QtWidgets.QMessageBox.question(
                self, APP, f"{q} is no longer in the file, so your text cannot be saved there. It is kept as a "
                "draft. Leave this question anyway?",
                QtWidgets.QMessageBox.Yes | QtWidgets.QMessageBox.No, QtWidgets.QMessageBox.No)
            return r == QtWidgets.QMessageBox.Yes

        # ------------------------------------------------------------------ reading

        def visible(self) -> List[Block]:
            if not self.seg:
                return []
            if not self.filter_box.isChecked():
                return list(self.seg.blocks)
            return [b for b in self.seg.blocks if unanswered(b) or b.q == self.q]

        def block(self) -> Optional[Block]:
            return self.seg.find(self.q) if self.seg and self.q else None

        def refresh(self) -> bool:
            """Re-reads the current file; on a change re-parses and finds the question by its number."""
            if not self.seg:
                return False
            try:
                changed = self.seg.load()
            except OSError as e:
                self.set_status(f"Cannot read {self.seg.path}: {e}", warn=True)
                return False
            if changed:
                b = self.block()
                if b is None and self.q:
                    self.gone = True
                    self.set_status(f"file changed on disk, reloaded · {self.q} is no longer in the file; "
                                    "your text is kept, unsaved", warn=True)
                else:
                    self.gone = False
                    if b is not None and not self.edited():
                        self.base_answer = b.answer
                        self._fill_box(b.answer)
                    self.set_status("file changed on disk, reloaded")
                if self.source:
                    files = self.source.files()
                    if files != [self.seg_box.itemData(i) for i in range(self.seg_box.count())]:
                        self._fill_segments(files)
                self.render_all()
            return changed

        def _on_disk_signal(self, path):
            if os.path.exists(path) and path not in self.watcher.files():
                self.watcher.addPath(path)
            QtCore.QTimer.singleShot(250, self.refresh)

        # ------------------------------------------------------------------ editing and saving

        def text(self) -> str:
            return self.box.toPlainText()

        def edited(self) -> bool:
            return self.q is not None and normalize_answer(self.text()) != normalize_answer(self.base_answer)

        def _fill_box(self, text):
            self._filling = True
            self.box.setPlainText(text)
            self._filling = False

        def _on_typed(self):
            if not self._filling:
                self.draft_timer.start()

        def write_draft(self):
            if not (self.seg and self.q):
                return
            key = (self.seg.path, self.q)
            if self.edited() or self.gone:
                self.pending[key] = self.text()
                self.drafts.put(self.seg.path, self.q, self.text())
            else:
                self.pending.pop(key, None)
                self.drafts.drop(self.seg.path, self.q)

        def commit_current(self) -> bool:
            """Saves the typed answer if it changed. False means: stay here (the user cancelled)."""
            if not (self.seg and self.q):
                return True
            self.draft_timer.stop()
            if self.gone or (self.refresh() and self.gone):
                if not self.edited():
                    return True
                self.write_draft()
                return self.ask_leave_gone(self.q)
            if not self.edited():
                self.pending.pop((self.seg.path, self.q), None)
                self.drafts.drop(self.seg.path, self.q)
                return True
            return self._save(force=False)

        def _save(self, force) -> bool:
            q, text = self.q, self.text()
            try:
                self.seg.save(q, text, self.base_answer, force=force)
            except Conflict as c:
                self.write_draft()
                if self.ask_conflict(q, c.current) == "overwrite":
                    return self._save(force=True)
                self.set_status(f"{q}: not saved, the answer on disk changed (see the file)", warn=True)
                return False
            except Gone:
                self.gone = True
                self.write_draft()
                self.render_all()
                return self.ask_leave_gone(q)
            except (OSError, SaveError) as e:
                self.write_draft()
                self.set_status(f"{q}: NOT saved: {e}. Your text is kept as a draft.", warn=True)
                return False
            self.base_answer = normalize_answer(text)
            self.pending.pop((self.seg.path, q), None)
            self.drafts.drop(self.seg.path, q)
            self.set_status(f"saved {time.strftime('%H:%M')} · {q} in {os.path.basename(self.seg.path)}")
            self.render_all()
            return True

        def save_now(self):
            if not (self.seg and self.q):
                return
            if self.gone:
                self.set_status(f"{self.q} is no longer in the file; your text is kept as a draft", warn=True)
                self.write_draft()
                return
            if self.edited():
                self.commit_current()
            else:
                self.refresh()
                self.set_status("nothing to save")

        # ------------------------------------------------------------------ navigation

        def go(self, q: Optional[str], seg_path: Optional[str] = None) -> bool:
            if not self.commit_current():
                return False
            if seg_path and (not self.seg or seg_path != self.seg.path):
                self._show_segment(seg_path, q)
                return True
            self.refresh()
            self._show(q)
            return True

        def step(self, d):
            vis = self.visible()
            qs = [b.q for b in vis]
            if not qs:
                return
            if self.q in qs:
                j = qs.index(self.q) + d
                if 0 <= j < len(qs):
                    self.go(qs[j])
                return
            # the current question is gone from the file (or filtered out): move by number
            n = int(self.q[1:]) if self.q else -1
            after = [q for q in qs if int(q[1:]) > n]
            before = [q for q in qs if int(q[1:]) < n]
            target = (after[0] if after else None) if d > 0 else (before[-1] if before else None)
            if target:
                self.go(target)

        def step_segment(self, d):
            n = self.seg_box.count()
            if n:
                i = min(max(self.seg_box.currentIndex() + d, 0), n - 1)
                if i != self.seg_box.currentIndex():
                    self.go(None, self.seg_box.itemData(i))

        def _on_segment_picked(self, i):
            p = self.seg_box.itemData(i)
            if self.seg and p == self.seg.path:
                return
            if not self.go(None, p):
                self.seg_box.setCurrentIndex([self.seg_box.itemData(k) for k in range(self.seg_box.count())]
                                             .index(self.seg.path))

        def _on_filter(self, on):
            self.state.set("unanswered_only", bool(on))
            self.render_all()

        def _show_segment(self, path, q=None):
            if self.seg:
                self.watcher.removePaths(self.watcher.files() or [])
            self.seg = QuestionsFile(path)
            try:
                self.seg.load()
            except OSError as e:
                self.set_status(f"Cannot read {path}: {e}", warn=True)
            self.watcher.addPath(path)
            files = [self.seg_box.itemData(i) for i in range(self.seg_box.count())]
            if path in files:
                self.seg_box.setCurrentIndex(files.index(path))
            if q is None or self.seg.find(q) is None:
                vis = self.visible() or self.seg.blocks
                q = vis[0].q if vis else None
            self.q = None
            self._show(q)

        def _show(self, q):
            self.q = q
            self.gone = False
            b = self.block()
            if b is None:
                self.q = None
                self.base_answer = ""
                self._fill_box("")
            else:
                self.base_answer = b.answer
                pend = self.pending.get((self.seg.path, q))
                self._fill_box(pend if pend is not None else b.answer)
                if pend is not None and normalize_answer(pend) != b.answer:
                    self.set_status(f"{q}: unsaved text from an earlier session put back")
            self.box.setEnabled(self.q is not None)
            self.render_all()
            self.box.setFocus()
            self.box.moveCursor(QtGui.QTextCursor.End)

        # ------------------------------------------------------------------ drawing

        def set_status(self, text, warn=False):
            self.status.setText(text)
            self.status.setStyleSheet(f"color: {self.tok['warn']}; font-weight: bold;" if warn else "")

        def render_all(self):
            self.render_chips()
            self.render_head()
            self.render_fields()

        def render_head(self):
            b = self.block()
            blocks = self.seg.blocks if self.seg else []
            if b is not None:
                self.head.setText(f"{b.q} · {b.status}")
            elif self.q:
                self.head.setText(f"{self.q} · not in the file")
            else:
                self.head.setText("No question")
            qs = [x.q for x in blocks]
            pos = qs.index(self.q) + 1 if self.q in qs else 0
            left = sum(1 for x in blocks if unanswered(x))
            self.counter.setText(f"{pos} / {len(blocks)} · {left} unanswered")
            vis = [x.q for x in self.visible()]
            i = vis.index(self.q) if self.q in vis else -1
            self.prev_btn.setEnabled(i > 0)
            self.next_btn.setEnabled(0 <= i < len(vis) - 1 or (i < 0 and bool(vis)))
            name = os.path.basename(self.seg.path) if self.seg else ""
            self.setWindowTitle(f"{self.q or ''} · {name} — {APP}" if self.q else APP)

        def render_chips(self):
            if not hasattr(self, "chip_flow"):
                return
            while self.chip_flow.count():
                w = self.chip_flow.takeAt(0).widget()
                if w:
                    w.hide()
                    w.deleteLater()
            t = theme_tokens(self.theme)
            pt = max(8, self.font_pt - 2)
            for b in self.visible():
                st = b.status if b.status in STATUSES else "open"
                chip = QtWidgets.QPushButton(b.q, self.chip_host)
                chip.setObjectName("chip")
                chip.setToolTip(f"{b.q} · {b.status}" + (" · no answer yet" if not b.answer else ""))
                chip.setFocusPolicy(QtCore.Qt.TabFocus)
                cur = b.q == self.q
                chip.setStyleSheet(
                    f"QPushButton#chip {{ background: {t['chip_' + st]}; color: {t['chip_text_' + st]};"
                    f" font-size: {pt}pt; padding: 2px 7px; border-radius: 9px;"
                    f" border: {3 if cur else 1}px solid {t['focus'] if cur else t['chip_' + st]};"
                    f" font-weight: {'bold' if cur else 'normal'}; }}")
                chip.clicked.connect(lambda _=False, q=b.q: self.go(q))
                chip.ensurePolished()  # so that its size hint already has the chip style
                chip.show()
                self.chip_flow.addWidget(chip)
            # Up to three rows show at once; more scroll inside the bar.
            first = self.chip_flow.itemAt(0)
            row = first.sizeHint().height() if first else 24
            sp = self.chip_flow.spacing()
            w = max(self.chip_area.width() - self.chip_area.verticalScrollBar().sizeHint().width(), 200)
            h = self.chip_flow.heightForWidth(w)
            self.chip_host.setMinimumHeight(h)
            self.chip_area.setFixedHeight(min(max(h, row), 3 * row + 2 * sp) + 2)
            cur = next((self.chip_flow.itemAt(i).widget() for i in range(self.chip_flow.count())
                        if self.chip_flow.itemAt(i).widget().text() == self.q), None)
            if cur is not None:
                QtCore.QTimer.singleShot(0, lambda c=cur: self.chip_area.ensureWidgetVisible(c, 0, 4))

        def render_fields(self):
            if not hasattr(self, "fields"):
                return
            t = theme_tokens(self.theme)
            b = self.block()
            if b is None:
                self.fields.setHtml(f"<p style='color:{t['muted']}'>"
                                    + ("No questions in this file." if self.seg and not self.seg.blocks else "")
                                    + "</p>")
                return
            rows = []
            for key, label in FIELD_LABELS:
                if b.fields.get(key):
                    rows.append((label, md_to_html(b.fields[key], t["code_bg"]), t["label"], t["text"]))
            if b.notes:
                rows.append(("Claude notes", md_to_html(b.notes, t["code_bg"]), t["label"], t["notes"]))
            cells = "".join(
                f"<tr><td width='18%' style='color:{lc}; font-weight:bold; padding:6px 12px 10px 0;'>{label}</td>"
                f"<td style='color:{tc}; padding:6px 0 10px 0;'>{html}</td></tr>"
                for label, html, lc, tc in rows)
            sb = self.fields.verticalScrollBar().value()
            self.fields.setHtml(f"<table width='100%' cellspacing='0' cellpadding='0'>{cells}</table>")
            self.fields.verticalScrollBar().setValue(sb if self.fields.property("q") == b.q else 0)
            self.fields.setProperty("q", b.q)

        def resizeEvent(self, e):
            super().resizeEvent(e)
            self.render_chips()

        # ------------------------------------------------------------------ closing

        def closeEvent(self, e):
            if not self.commit_current():
                e.ignore()
                return
            self.state.set("theme", self.theme)
            self.state.set("font_pt", self.font_pt)
            self.state.set("geometry", bytes(self.saveGeometry().toBase64()).decode())
            if self.source:
                pos = dict(self.state.get("positions") or {})
                pos[self.source.path] = {"segment": self.seg.path if self.seg else None, "q": self.q}
                self.state.set("positions", pos)
                self.state.set("last", self.source.path)
            self.state.save()
            e.accept()


# -------------------------------------------------------------------------------------------------------------- main


def main(argv=None) -> int:
    import argparse

    ap = argparse.ArgumentParser(prog=APP, description="One open question at a time, with an answer box.")
    ap.add_argument("path", nargs="?", help="project folder, questions folder or one questions file "
                                            "(default: the last one used)")
    ap.add_argument("--version", action="version", version=f"{APP} {VERSION}")
    args = ap.parse_args(argv)
    if not HAVE_QT:
        print(f"{APP}: PyQt5 is not installed for {sys.executable}; run tools/questions/install.sh --check",
              file=sys.stderr)
        return 1
    state, drafts = State(), Drafts()
    target = args.path or state.get("last")
    source = None
    if target:
        try:
            source = Source(target)
        except FileNotFoundError:
            print(f"{APP}: not found: {target}", file=sys.stderr)
            if args.path:
                return 1
    app = QtWidgets.QApplication(sys.argv[:1])
    app.setApplicationName(APP)
    app.setDesktopFileName(APP)
    win = MainWindow(source, state, drafts)
    win.show()
    if source is None:
        QtCore.QTimer.singleShot(0, win.pick_folder)
    return app.exec_()


if __name__ == "__main__":
    sys.exit(main())
