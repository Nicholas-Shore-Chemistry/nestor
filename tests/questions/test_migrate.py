"""migrate.py: an old one-table-row-per-question file becomes segment files in the block format."""
import io
import os
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout

from _load import FIXTURES, fixture, migrate, viewer

mg = migrate()
nq = viewer()
OLD = fixture("old-style.md").decode("utf-8")


class MigrateTest(unittest.TestCase):
    def setUp(self):
        self.segs = mg.migrate(OLD)
        self.by = {s.filename: s for s in self.segs}
        self.blocks = {}
        for s in self.segs:
            for b in nq.parse(mg.render(s).encode("utf-8")):
                self.blocks[b.q] = b

    def test_segments(self):
        self.assertEqual(
            [s.filename for s in self.segs],
            ["R01-open-questions.md", "R02-lookup-and-follow-up-questions.md", "R03-status.md",
             "R17-screens-a-design-gaps.md"],
        )
        self.assertTrue(mg.render(self.by["R17-screens-a-design-gaps.md"]).startswith(
            "# R17 — screens-a design gaps (2026-11-29)\n\nRows from the review of screens-a.\n\n### Q192 · answered\n"))
        self.assertTrue(mg.render(self.by["R01-open-questions.md"]).startswith("# R01 — Open questions\n\n"))

    def test_blocks_and_statuses(self):
        self.assertEqual(
            {q: b.status for q, b in self.blocks.items()},
            {"Q01": "answered", "Q02": "answered", "Q05": "resolved", "Q07": "partly", "Q08": "answered",
             "Q65": "resolved", "Q66": "answered", "Q67": "answered", "Q192": "answered", "Q193": "open"},
        )

    def test_fields(self):
        b = self.blocks["Q01"]
        self.assertEqual(b.fields, {
            "Question": "Does your copy of the baseline define the object types?",
            "Assumption": "The four types of `method.md`.",
            "Affects": "`docs/research/method.md`",
            "Owner action": "Confirm or correct.",
        })
        self.assertEqual(self.blocks["Q192"].fields["Affects"], "`ui/strip-model.ts`")

    def test_answers_and_notes(self):
        b = self.blocks
        r = "\n\n**Q01 to Q02.** Confirmed as assumed."  # from the rulings list, test_rulings_list_items_become_answers
        self.assertEqual(b["Q01"].answer,
                         "The baseline strictly defines only deliverables.\nI want to go a step beyond that." + r)
        self.assertEqual(b["Q02"].answer, "YES" + r)
        self.assertEqual(b["Q05"].answer, "One call per entity is fine.")
        self.assertEqual(b["Q05"].notes, "**Resolved 2026-11-22 (Round 3):** single calls, see Q65.")
        self.assertEqual(b["Q07"].answer, "")
        self.assertEqual(b["Q07"].notes, "**Partly resolved 2026-11-22:** login works; token lifetime still open.")
        self.assertEqual(b["Q66"].answer, "Confirmed.")
        self.assertEqual(b["Q66"].notes,
                         "**Confirmed 2026-11-23** (live session): as written.\n- with a list item the owner added")
        self.assertEqual(b["Q67"].answer, "Summing happens only in the app.")
        self.assertEqual(b["Q67"].fields["Owner action"], "Confirm.")
        self.assertEqual(b["Q192"].answer, "85 % please")
        self.assertEqual(b["Q193"].answer, "")

    def test_other_material_kept_in_intro(self):
        r01 = mg.render(self.by["R01-open-questions.md"])
        self.assertIn("**Handled rows (2026-11-22):** Q05 is marked **RESOLVED**", r01)
        self.assertNotIn("| # | Question |", r01)
        r02 = mg.render(self.by["R02-lookup-and-follow-up-questions.md"])
        self.assertIn("Owner ruling 2026-11-22: **no functional changes upstream.**", r02)
        self.assertIn("### Facts found\n\n| Fact | Source | Settles or changes |\n| --- | --- | --- |\n"
                      "| No field for loads. | schema | Q09 → Q68 |", r02)
        self.assertIn("### Follow-up questions", r02)
        r03 = mg.render(self.by["R03-status.md"])
        self.assertIn("| Q05 | resolved | deployed |", r03)
        self.assertIn("Recorded by the controller session. Q66 is now a ruling.", r03)
        self.assertEqual(nq.parse(r03.encode()), [])

    def test_rulings_list_items_become_answers(self):
        self.assertEqual(self.blocks["Q08"].answer,
                         "**Q08.** Confirmed: the store keeps it in memory\nuntil the app restarts.")
        self.assertTrue(self.blocks["Q01"].answer.endswith("\n\n**Q01 to Q02.** Confirmed as assumed."))
        self.assertTrue(self.blocks["Q02"].answer.endswith("\n\n**Q01 to Q02.** Confirmed as assumed."))
        r03 = mg.render(self.by["R03-status.md"])
        self.assertNotIn("**Q08.**", r03)
        self.assertIn("- **New, separate small build: a test.** Stays in the intro.", r03)
        self.assertIn("- **Q99 confirmed.** No such question; stays in the intro.", r03)

    def test_check_passes_and_counts(self):
        self.assertEqual(mg.check(OLD, self.segs), [])
        self.assertEqual([(s.filename, len(s.blocks)) for s in self.segs],
                         [("R01-open-questions.md", 5), ("R02-lookup-and-follow-up-questions.md", 3),
                          ("R03-status.md", 0), ("R17-screens-a-design-gaps.md", 2)])

    def test_check_catches_a_lost_answer_and_a_duplicate(self):
        segs = mg.migrate(OLD)
        segs[0].blocks[0].answer = "something else"
        self.assertTrue(any("Q01" in p for p in mg.check(OLD, segs)))
        dup = OLD + "\n## Round 18 (2026-12-01): again\n\n| Q | Question | Assumption | Affects | Owner action | Answer |\n" \
                    "| --- | --- | --- | --- | --- | --- |\n| Q192 | again | x | y | z | |\n"
        self.assertTrue(any("Q192" in p for p in mg.check(dup, mg.migrate(dup))))

    def test_answer_line_that_looks_like_a_heading_is_escaped(self):
        old = "# Open questions\n\n| # | Question | Assumption taken | Depends on it | Owner action |\n" \
              "| --- | --- | --- | --- | --- |\n| Q01 | q | a | d | o |\n--- not a rule for me\n"
        segs = mg.migrate(old)
        self.assertEqual(mg.check(old, segs), [])
        self.assertEqual(nq.parse(mg.render(segs[0]).encode())[0].answer, "--- not a rule for me")

    def test_cli_writes_once_and_keeps_the_old_file(self):
        d = tempfile.mkdtemp(prefix="nq-mig-")
        self.addCleanup(shutil.rmtree, d)
        old = os.path.join(d, "OPEN-QUESTIONS.md")
        shutil.copy(os.path.join(FIXTURES, "old-style.md"), old)
        out = os.path.join(d, "questions")
        buf = io.StringIO()
        with redirect_stdout(buf):
            self.assertEqual(mg.main([old, out]), 0)
        self.assertIn("R01-open-questions.md: 5", buf.getvalue())
        self.assertIn("10 questions", buf.getvalue())
        self.assertEqual(sorted(os.listdir(out)), ["R01-open-questions.md", "R02-lookup-and-follow-up-questions.md",
                                                   "R03-status.md", "R17-screens-a-design-gaps.md", "README.md"])
        with open(old, "rb") as f:
            self.assertEqual(fixture("old-style.md"), f.read())
        with redirect_stdout(io.StringIO()):
            self.assertEqual(mg.main([old, out]), 1)


if __name__ == "__main__":
    unittest.main()
