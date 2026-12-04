"""The window, offscreen: navigation, save, reload on change, question gone, filter, close. Skips without PyQt5.

Set NQ_SCREENSHOTS=<folder> to write one screenshot per theme there.
"""
import os
import shutil
import tempfile
import unittest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from _load import FIXTURES, viewer  # noqa: E402

nq = viewer()

if nq.HAVE_QT:
    from PyQt5 import QtCore, QtWidgets
    from PyQt5.QtTest import QTest

    APP = QtWidgets.QApplication.instance() or QtWidgets.QApplication(["nq-test"])


@unittest.skipUnless(nq.HAVE_QT, "PyQt5 not installed")
class GuiTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="nq-gui-")
        self.addCleanup(shutil.rmtree, self.dir)
        self.env = {k: os.environ.get(k) for k in ("XDG_CONFIG_HOME", "XDG_STATE_HOME")}
        os.environ["XDG_CONFIG_HOME"] = os.path.join(self.dir, "config")
        os.environ["XDG_STATE_HOME"] = os.path.join(self.dir, "state")
        self.qdir = os.path.join(self.dir, "proj", "docs", "questions")
        os.makedirs(self.qdir)
        self.seg1 = os.path.join(self.qdir, "R01-method.md")
        shutil.copy(os.path.join(FIXTURES, "R01-method.md"), self.seg1)
        self.seg2 = os.path.join(self.qdir, "R02-more.md")
        with open(self.seg2, "w", encoding="utf-8") as f:
            f.write("# R02 — more (2026-11-21)\n\n### Q10 · open\n**Question:** Second file?\n**Answer:**\n")
        self.asked = []
        self.win = self.make()

    def make(self, restore=True):
        win = nq.MainWindow.__new__(nq.MainWindow)
        win.ask_restore = lambda found: self.asked.append(("restore", sorted(found))) or restore
        win.ask_conflict = lambda q, cur: self.asked.append(("conflict", q)) or self.conflict_answer
        win.ask_leave_gone = lambda q: self.asked.append(("gone", q)) or True
        self.conflict_answer = "cancel"
        nq.MainWindow.__init__(win, nq.Source(os.path.join(self.dir, "proj")), nq.State(), nq.Drafts())
        win.show()
        win.activateWindow()
        QTest.qWaitForWindowExposed(win)
        return win

    def tearDown(self):
        self.win.close()
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def read(self, p=None):
        with open(p or self.seg1, encoding="utf-8") as f:
            return f.read()

    def claude_edit(self, old, new, p=None):
        p = p or self.seg1
        data = self.read(p)
        assert old in data, old
        with open(p, "w", encoding="utf-8") as f:
            f.write(data.replace(old, new))

    def type(self, text):
        self.win.box.setFocus()
        self.win.box.selectAll()
        QTest.keyClicks(self.win.box, text)

    def test_opens_on_first_question_of_first_segment(self):
        w = self.win
        self.assertEqual((os.path.basename(w.seg.path), w.q), ("R01-method.md", "Q01"))
        self.assertEqual(w.seg_box.count(), 2)
        self.assertEqual(w.chip_flow.count(), 4)
        self.assertIn("Q01 · open", w.head.text())
        self.assertEqual(w.counter.text(), "1 / 4 · 2 unanswered")
        self.assertIn("280-character", w.fields.toPlainText())

    def test_fields_render_markdown(self):
        self.win.go("Q02")
        html = self.win.fields.toHtml()
        self.assertIn("first point", self.win.fields.toPlainText())
        self.assertIn("<li", html)
        self.assertRegex(html, r"font-family:[^;\"]+;[^>]*>code</span>", "code spans keep a fixed-pitch family")
        self.win.go("Q03")
        self.assertIn("Claude notes", self.win.fields.toPlainText())
        self.assertIn("worked into 04", self.win.fields.toPlainText())

    def test_navigate_saves_answer(self):
        self.type("Yes, 280.")
        QTest.keyClick(self.win, QtCore.Qt.Key_Right, QtCore.Qt.AltModifier)
        self.assertEqual(self.win.q, "Q02")
        self.assertIn("### Q01 · answered\n", self.read())
        self.assertIn("**Answer:**\nYes, 280.\n", self.read())
        QTest.keyClick(self.win, QtCore.Qt.Key_Left, QtCore.Qt.AltModifier)
        self.assertEqual((self.win.q, self.win.text()), ("Q01", "Yes, 280."))

    def test_ctrl_s_saves(self):
        self.type("Saved by key.")
        QTest.keyClick(self.win, QtCore.Qt.Key_S, QtCore.Qt.ControlModifier)
        self.assertIn("Saved by key.", self.read())
        self.assertTrue(self.win.status.text().startswith("saved "))

    def test_unchanged_navigation_writes_nothing(self):
        before = os.stat(self.seg1).st_mtime_ns
        self.win.step(1)
        self.win.step(1)
        self.assertEqual(os.stat(self.seg1).st_mtime_ns, before)

    def test_external_change_reloads_and_keeps_typed_text(self):
        self.type("my text")
        self.claude_edit("worked into 04", "worked into 07")
        self.claude_edit("Is a 280-character limit", "Is a 300-character limit")
        self.win.refresh()
        self.assertEqual(self.win.text(), "my text")
        self.assertIn("300-character", self.win.fields.toPlainText())
        self.assertIn("changed on disk, reloaded", self.win.status.text())
        self.win.step(1)
        data = self.read()
        self.assertIn("worked into 07", data)
        self.assertIn("**Answer:**\nmy text\n", data)

    def test_external_change_updates_untouched_box(self):
        self.win.go("Q02")
        self.claude_edit("Yes.\n\nA second paragraph", "Yes, as Claude recorded.\n\nA second paragraph")
        self.win.refresh()
        self.assertTrue(self.win.text().startswith("Yes, as Claude recorded."))
        self.assertFalse(self.win.edited())

    def test_conflict_asks_and_cancel_keeps_both(self):
        self.win.go("Q02")
        self.type("Mine.")
        self.claude_edit("Yes.\n\nA second", "Claude's.\n\nA second")
        self.assertFalse(self.win.go("Q03"))
        self.assertEqual(self.asked[-1], ("conflict", "Q02"))
        self.assertEqual(self.win.q, "Q02")
        self.assertEqual(self.win.text(), "Mine.")
        self.assertIn("Claude's.", self.read())
        self.conflict_answer = "overwrite"
        self.assertTrue(self.win.go("Q03"))
        self.assertIn("**Answer:**\nMine.\n", self.read())

    def test_question_gone_keeps_text(self):
        self.win.go("Q04")
        self.type("for a removed question")
        self.claude_edit("### Q04 · open", "### Q40 · open")
        self.win.save_now()
        self.assertTrue(self.win.gone)
        self.assertEqual(self.win.text(), "for a removed question")
        self.assertNotIn("for a removed question", self.read())
        self.assertEqual(nq.Drafts().get(self.seg1, "Q04"), "for a removed question")
        self.assertIn("no longer in the file", self.win.status.text())

    def test_question_gone_untouched_moves_on_without_asking(self):
        self.win.go("Q04")
        self.claude_edit("### Q04 · open", "### Q40 · open")
        self.win.refresh()  # as the file watcher does
        self.assertTrue(self.win.gone)
        self.win.step(-1)
        self.assertEqual(self.win.q, "Q03")
        self.assertNotIn(("gone", "Q04"), self.asked)

    def test_filter_unanswered(self):
        self.win.filter_box.setChecked(True)
        self.assertEqual([self.win.chip_flow.itemAt(i).widget().text() for i in range(self.win.chip_flow.count())],
                         ["Q01", "Q04"])
        self.win.step(1)
        self.assertEqual(self.win.q, "Q04")

    def test_segment_switch_saves_first(self):
        self.type("before switching")
        self.win.step_segment(1)
        self.assertEqual((os.path.basename(self.win.seg.path), self.win.q), ("R02-more.md", "Q10"))
        self.assertIn("before switching", self.read())

    def test_close_saves_and_remembers_position(self):
        self.win.go("Q02")
        self.type("closing text")
        self.win.toggle_theme()
        self.win.zoom(2)
        self.win.close()
        self.assertIn("closing text", self.read())
        st = nq.State()
        self.assertEqual(st.get("theme"), "dark")
        self.assertEqual(st.get("font_pt"), 14)
        self.assertEqual(st.get("positions")[self.qdir], {"segment": self.seg1, "q": "Q02"})
        self.win = self.make()
        self.assertEqual(self.win.q, "Q02")
        self.assertEqual(self.win.theme, "dark")

    def test_draft_written_on_pause_and_offered_back(self):
        self.type("typed, then a crash")
        self.win.write_draft()  # what the 2 s timer does
        self.assertEqual(nq.Drafts().get(self.seg1, "Q01"), "typed, then a crash")
        self.win.hide()  # a crash: no close, no save
        self.win.deleteLater()
        self.win = self.make(restore=True)
        self.assertEqual(self.asked[-1], ("restore", [(self.seg1, "Q01")]))
        self.assertEqual(self.win.text(), "typed, then a crash")
        self.win.step(1)
        self.assertIn("typed, then a crash", self.read())
        self.assertIsNone(nq.Drafts().get(self.seg1, "Q01"))

    def test_draft_timer_fires(self):
        self.win.draft_timer.setInterval(10)
        self.type("x")
        QTest.qWait(80)
        self.assertEqual(nq.Drafts().get(self.seg1, "Q01"), "x")

    def test_zoom_keys(self):
        QTest.keyClick(self.win, QtCore.Qt.Key_Equal, QtCore.Qt.ControlModifier)
        self.assertEqual(self.win.font_pt, 13)
        QTest.keyClick(self.win, QtCore.Qt.Key_Minus, QtCore.Qt.ControlModifier)
        QTest.keyClick(self.win, QtCore.Qt.Key_Minus, QtCore.Qt.ControlModifier)
        self.assertEqual(self.win.font_pt, 11)
        QTest.keyClick(self.win, QtCore.Qt.Key_0, QtCore.Qt.ControlModifier)
        self.assertEqual(self.win.font_pt, 12)

    def test_chip_bar_grows_to_show_wrapped_rows(self):
        with open(self.seg2, "w", encoding="utf-8") as f:
            f.write("# R02 — many\n\n" + "".join(
                f"### Q{n} · open\n**Question:** q{n}\n**Answer:**\n\n" for n in range(100, 140)))
        self.win.resize(900, 700)
        self.win.go(None, self.seg2)
        QTest.qWait(50)
        chip_h = self.win.chip_flow.itemAt(0).sizeHint().height()
        need = self.win.chip_flow.heightForWidth(self.win.chip_area.viewport().width())
        self.assertGreater(need, 2 * chip_h, "40 chips wrap into three rows or more at 900 px")
        self.assertGreaterEqual(self.win.chip_area.height(), min(need, 3 * chip_h))

    def test_screenshots(self):
        out = os.environ.get("NQ_SCREENSHOTS")
        if not out:
            self.skipTest("NQ_SCREENSHOTS not set")
        self.win.resize(1100, 760)
        self.win.go("Q02")
        for theme in ("light", "dark"):
            if self.win.theme != theme:
                self.win.toggle_theme()
            QTest.qWait(50)
            self.win.grab().save(os.path.join(out, f"nestor-questions-{theme}.png"))


if __name__ == "__main__":
    unittest.main()
