"""Parser and splice of nestor-questions (no Qt needed)."""
import unittest

from _load import fixture, viewer

nq = viewer()
SEG = fixture("R01-method.md")


def by_q(data):
    return {b.q: b for b in nq.parse(data)}


class ParseTest(unittest.TestCase):
    def test_blocks_and_order(self):
        self.assertEqual([b.q for b in nq.parse(SEG)], ["Q01", "Q02", "Q03", "Q04"])

    def test_status_and_fields(self):
        b = by_q(SEG)
        self.assertEqual(b["Q01"].status, "open")
        self.assertEqual(b["Q03"].status, "resolved")
        self.assertEqual(b["Q01"].fields["Question"], "Is a 280-character limit per note acceptable?")
        self.assertEqual(b["Q01"].fields["Assumption"], "Yes; it keeps a note to **one** statement.")
        self.assertEqual(b["Q01"].fields["Affects"], "`docs/method.md` (phase 1)")
        self.assertEqual(b["Q01"].fields["Owner action"], "Confirm, or name another limit.")

    def test_multiline_field(self):
        q = by_q(SEG)["Q02"].fields["Question"]
        self.assertTrue(q.startswith("May the owner correct a typo in phase 1?\nIt runs over"))
        self.assertTrue(q.endswith("- first point\n- second point"))

    def test_answer_and_notes(self):
        b = by_q(SEG)
        self.assertEqual(b["Q01"].answer, "")
        self.assertEqual(b["Q02"].answer, "Yes.\n\nA second paragraph of the answer.")
        self.assertEqual(b["Q03"].answer, "File route first.")
        self.assertEqual(
            b["Q03"].notes,
            "**Resolved 2026-11-22:** worked into 04 by brief B3.\n**Partly 2026-11-23:** the second route is still open.",
        )
        self.assertEqual(b["Q02"].notes, "")

    def test_rule_line_ends_block(self):
        b = by_q(SEG)["Q03"]
        self.assertNotIn(b"Closing remarks", SEG[b.start:b.end])
        self.assertEqual(by_q(SEG)["Q04"].answer, "")

    def test_heading_needs_status(self):
        data = b"### Q154: reply to the owner\n\ntext\n### Q155 \xc2\xb7 open\n**Question:** x\n**Answer:**\n"
        self.assertEqual([b.q for b in nq.parse(data)], ["Q155"])

    def test_inline_answer_on_marker_line(self):
        data = "### Q9 · open\n**Question:** x\n**Answer:** short\nmore\n".encode()
        self.assertEqual(nq.parse(data)[0].answer, "short\nmore")

    def test_no_answer_marker(self):
        data = "### Q9 · open\n**Question:** x\n\n## Next\n".encode()
        b = nq.parse(data)[0]
        self.assertEqual(b.answer, "")
        out = nq.splice(data, b, "yes")
        self.assertEqual(out.decode(), "### Q9 · answered\n**Question:** x\n**Answer:**\nyes\n\n## Next\n")


class SpliceTest(unittest.TestCase):
    def check_only_block_changed(self, old, new, block):
        self.assertEqual(new[: block.start], old[: block.start])
        tail = len(old) - block.end
        self.assertEqual(new[len(new) - tail :], old[block.end :])

    def test_answer_open_question(self):
        b = by_q(SEG)["Q01"]
        out = nq.splice(SEG, b, "Yes, 280 is fine.")
        self.check_only_block_changed(SEG, out, b)
        nb = by_q(out)["Q01"]
        self.assertEqual(nb.status, "answered")
        self.assertEqual(nb.answer, "Yes, 280 is fine.")
        self.assertIn("**Answer:**\nYes, 280 is fine.\n\n### Q02 · answered".encode(), out)

    def test_only_answer_bytes_and_status_change(self):
        b = by_q(SEG)["Q02"]
        out = nq.splice(SEG, b, "No.")
        self.assertEqual(out, SEG.replace(b"Yes.\n\nA second paragraph of the answer.", b"No."))

    def test_resolved_keeps_status_and_notes(self):
        b = by_q(SEG)["Q03"]
        out = nq.splice(SEG, b, "File route first.\nAnd the other later.")
        nb = by_q(out)["Q03"]
        self.assertEqual(nb.status, "resolved")
        self.assertEqual(nb.notes, b.notes)
        self.assertIn(b"And the other later.\n\n**Resolved 2026-11-22:**", out)

    def test_blank_line_before_note_added(self):
        data = "### Q9 · open\n**Question:** x\n**Answer:**\n**Resolved 2026-11-22:** done.\n".encode()
        out = nq.splice(data, nq.parse(data)[0], "ok")
        self.assertEqual(out.decode(), "### Q9 · answered\n**Question:** x\n**Answer:**\nok\n\n**Resolved 2026-11-22:** done.\n")

    def test_empty_answer_sets_open_again(self):
        b = by_q(SEG)["Q02"]
        out = nq.splice(SEG, b, "  \n\n")
        nb = by_q(out)["Q02"]
        self.assertEqual((nb.status, nb.answer), ("open", ""))
        self.assertIn(b"**Answer:**\n\n### Q03", out)

    def test_eof_no_newline(self):
        data = SEG.rstrip(b"\n")
        b = by_q(data)["Q04"]
        out = nq.splice(data, b, "Done.")
        self.assertTrue(out.endswith(b"**Answer:**\nDone."))
        self.assertEqual(by_q(out)["Q04"].answer, "Done.")
        out2 = nq.splice(SEG, by_q(SEG)["Q04"], "Done.")
        self.assertTrue(out2.endswith(b"**Answer:**\nDone.\n"))

    def test_crlf(self):
        data = SEG.replace(b"\n", b"\r\n")
        b = by_q(data)["Q02"]
        self.assertEqual(b.answer, "Yes.\n\nA second paragraph of the answer.")
        out = nq.splice(data, b, "one\ntwo")
        self.assertNotIn(b"\n", out.replace(b"\r\n", b""))
        self.assertEqual(by_q(out)["Q02"].answer, "one\ntwo")
        self.assertEqual(out, data.replace(b"Yes.\r\n\r\nA second paragraph of the answer.", b"one\r\ntwo"))

    def test_escape_round_trip(self):
        text = "### not a heading\n## nor this\n# nor this\n---\n**Resolved 2026-01-01:** mine\n\\# kept\nplain"
        b = by_q(SEG)["Q01"]
        out = nq.splice(SEG, b, text)
        self.assertEqual([x.q for x in nq.parse(out)], ["Q01", "Q02", "Q03", "Q04"])
        nb = by_q(out)["Q01"]
        self.assertEqual(nb.answer, text)
        self.assertEqual(nb.notes, "")

    def test_unicode_and_offsets(self):
        b = by_q(SEG)["Q01"]
        out = nq.splice(SEG, b, "Ja, 280 Zeichen — passt. ✓")
        self.assertEqual(by_q(out)["Q01"].answer, "Ja, 280 Zeichen — passt. ✓")
        self.assertEqual(by_q(out)["Q02"].answer, by_q(SEG)["Q02"].answer)

    def test_trailing_spaces_on_lines_trimmed_only_at_end(self):
        b = by_q(SEG)["Q01"]
        out = nq.splice(SEG, b, "\n\nfirst\n\n  indented\n\n\n")
        self.assertEqual(by_q(out)["Q01"].answer, "first\n\n  indented")


if __name__ == "__main__":
    unittest.main()
