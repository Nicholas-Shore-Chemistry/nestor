"""In-place save, hash check, conflict handling, source resolution, drafts and state (no Qt needed)."""
import os
import shutil
import stat
import tempfile
import unittest

from _load import FIXTURES, fixture, viewer

nq = viewer()


class Tmp(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="nq-")
        self.addCleanup(shutil.rmtree, self.dir)
        self.path = os.path.join(self.dir, "R01-method.md")
        shutil.copy(os.path.join(FIXTURES, "R01-method.md"), self.path)

    def read(self):
        with open(self.path, "rb") as f:
            return f.read()

    def claude_edit(self, old, new):
        """Another writer replaces the file the way an editor would: new inode via rename."""
        data = self.read().replace(old, new)
        tmp = self.path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        mode = stat.S_IMODE(os.stat(self.path).st_mode)
        os.replace(tmp, self.path)
        os.chmod(self.path, mode)


class SaveTest(Tmp):
    def test_in_place_keeps_inode_and_mode(self):
        os.chmod(self.path, 0o664)
        before = os.stat(self.path)
        qf = nq.QuestionsFile(self.path)
        qf.load()
        qf.save("Q01", "Fine.", "")
        after = os.stat(self.path)
        self.assertEqual((after.st_ino, stat.S_IMODE(after.st_mode), after.st_uid, after.st_gid),
                         (before.st_ino, 0o664, before.st_uid, before.st_gid))
        self.assertEqual(qf.find("Q01").answer, "Fine.")
        self.assertEqual(qf.find("Q01").status, "answered")
        self.assertEqual(self.read(), nq.splice(fixture("R01-method.md"), nq.parse(fixture("R01-method.md"))[0], "Fine."))

    def test_load_reports_change_by_hash(self):
        qf = nq.QuestionsFile(self.path)
        self.assertTrue(qf.load())
        self.assertFalse(qf.load())
        os.utime(self.path, (1, 1))
        self.assertFalse(qf.load(), "mtime alone is no change")
        self.claude_edit(b"File route first.", b"File route first, said Claude.")
        self.assertTrue(qf.load())

    def test_claude_edit_elsewhere_is_kept(self):
        qf = nq.QuestionsFile(self.path)
        qf.load()
        self.claude_edit(b"**Resolved 2026-11-22:** worked into 04", b"**Resolved 2026-11-22:** worked into 05")
        qf.save("Q01", "Fine.", "")
        data = self.read()
        self.assertIn(b"worked into 05", data)
        self.assertIn(b"**Answer:**\nFine.\n", data)

    def test_conflict_same_answer(self):
        qf = nq.QuestionsFile(self.path)
        qf.load()
        base = qf.find("Q02").answer
        self.claude_edit(b"Yes.\n\nA second", b"Yes, edited by Claude.\n\nA second")
        with self.assertRaises(nq.Conflict) as cm:
            qf.save("Q02", "No.", base)
        self.assertTrue(cm.exception.current.startswith("Yes, edited by Claude."))
        self.assertIn(b"Yes, edited by Claude.", self.read())
        qf.save("Q02", "No.", base, force=True)
        self.assertEqual(qf.find("Q02").answer, "No.")

    def test_no_conflict_when_disk_already_has_the_text(self):
        qf = nq.QuestionsFile(self.path)
        qf.load()
        self.claude_edit(b"**Answer:**\n\n### Q02", b"**Answer:**\nSame.\n\n### Q02")
        qf.save("Q01", "Same.", "")
        self.assertEqual(qf.find("Q01").answer, "Same.")

    def test_gone(self):
        qf = nq.QuestionsFile(self.path)
        qf.load()
        self.claude_edit(b"### Q04 \xc2\xb7 open", b"### Q99 \xc2\xb7 open")
        with self.assertRaises(nq.Gone):
            qf.save("Q04", "text", "")
        self.assertNotIn(b"text", self.read()[-20:])

    def test_unchanged_answer_writes_nothing(self):
        qf = nq.QuestionsFile(self.path)
        qf.load()
        os.utime(self.path, (1, 1))
        self.assertFalse(qf.save("Q02", "Yes.\n\nA second paragraph of the answer.\n", qf.find("Q02").answer))
        self.assertEqual(os.stat(self.path).st_mtime, 1)

    def test_write_in_place_shorter(self):
        nq.write_in_place(self.path, b"short")
        self.assertEqual(self.read(), b"short")


class SourceTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="nq-src-")
        self.addCleanup(shutil.rmtree, self.dir)

    def touch(self, *parts):
        p = os.path.join(self.dir, *parts)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write("# x\n")
        return p

    def test_project_folder_with_questions_dir(self):
        b = self.touch("docs", "questions", "R02-b.md")
        a = self.touch("docs", "questions", "R01-a.md")
        self.touch("docs", "questions", "README.md")
        self.touch("docs", "OPEN-QUESTIONS.md")
        self.assertEqual(nq.Source(self.dir).files(), [a, b])

    def test_project_folder_single_file(self):
        f = self.touch("docs", "OPEN-QUESTIONS.md")
        self.assertEqual(nq.Source(self.dir).files(), [f])

    def test_questions_folder_and_file(self):
        a = self.touch("q", "R01-a.md")
        self.assertEqual(nq.Source(os.path.join(self.dir, "q")).files(), [a])
        self.assertEqual(nq.Source(a).files(), [a])

    def test_missing(self):
        with self.assertRaises(FileNotFoundError):
            nq.Source(os.path.join(self.dir, "nope"))


class DraftsStateTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="nq-xdg-")
        self.addCleanup(shutil.rmtree, self.dir)
        self.env = {k: os.environ.get(k) for k in ("XDG_CONFIG_HOME", "XDG_STATE_HOME")}
        os.environ["XDG_CONFIG_HOME"] = os.path.join(self.dir, "config")
        os.environ["XDG_STATE_HOME"] = os.path.join(self.dir, "state")

    def tearDown(self):
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def test_drafts(self):
        d = nq.Drafts()
        self.assertEqual(d.path, os.path.join(self.dir, "state", "nestor-questions", "drafts.json"))
        d.put("/p/R01.md", "Q01", "half an answer")
        self.assertEqual(nq.Drafts().get("/p/R01.md", "Q01"), "half an answer")
        self.assertEqual(list(nq.Drafts().all()), [("/p/R01.md", "Q01")])
        d.drop("/p/R01.md", "Q01")
        self.assertEqual(nq.Drafts().all(), {})

    def test_state_and_theme(self):
        s = nq.State()
        self.assertEqual(s.get("theme"), "light")
        self.assertEqual(s.get("font_pt"), 12)
        s.set("theme", "dark")
        s.save()
        self.assertEqual(nq.State().get("theme"), "dark")
        os.makedirs(os.path.join(self.dir, "config", "nestor-questions"), exist_ok=True)
        with open(os.path.join(self.dir, "config", "nestor-questions", "theme.json"), "w") as f:
            f.write('{"font_pt": 14, "dark": {"page": "#000000"}}')
        tok = nq.theme_tokens("dark")
        self.assertEqual(tok["page"], "#000000")
        self.assertEqual(tok["text"], nq.CORE_THEMES["dark"]["text"])
        self.assertEqual(nq.instance_font_pt(), 14)

    def test_core_contrast(self):
        for name, tok in nq.CORE_THEMES.items():
            self.assertGreaterEqual(nq.contrast(tok["text"], tok["page"]), 7, name)
            self.assertGreaterEqual(nq.contrast(tok["label"], tok["page"]), 7, name)
            self.assertGreaterEqual(nq.contrast(tok["notes"], tok["page"]), 7, name)
            self.assertGreaterEqual(nq.contrast(tok["text"], tok["box"]), 7, name)
            self.assertGreaterEqual(nq.contrast(tok["text"], tok["code_bg"]), 7, name)
            for st in nq.STATUSES:
                self.assertGreaterEqual(nq.contrast(tok["chip_text_" + st], tok["chip_" + st]), 4.5, f"{name} {st}")


if __name__ == "__main__":
    unittest.main()
