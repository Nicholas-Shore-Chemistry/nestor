# Open questions

Questions only the owner can answer, in one table. Rows are numbered `Q<nn>` and never renumbered.

**Handled rows (2026-11-22):** Q05 is marked **RESOLVED** in its row; Q07 is **PARTLY RESOLVED**.

| # | Question | Assumption taken | Depends on it | Owner action | Owner Response
| --- | --- | --- | --- | --- |----


| Q01 | Does your copy of the baseline define the object types? | The four types of `method.md`. | `docs/research/method.md` | Confirm or correct. |
The baseline strictly defines only deliverables.
I want to go a step beyond that.

| Q02 | Is a 280-character limit per note acceptable? | Yes. | `docs/research/method.md` (phase 1 rules) | Confirm, or name another limit. | YES

| Q05 **RESOLVED** | No batch-write tool exists; how should an upload work? | One call per entity. | `04-export.md` | Decide. | One call per entity is fine.
**Resolved 2026-11-22 (Round 3):** single calls, see Q65.

| Q07 **PARTLY RESOLVED** | Can a desktop app finish the login? | Yes, loopback redirect. | `04-export.md` | Test it live. |
**Partly resolved 2026-11-22:** login works; token lifetime still open.

| Q08 | A question nobody answered yet. | Default kept. | 02 | Answer. |

## Round 2 (2026-11-22): lookup and follow-up questions

Owner ruling 2026-11-22: **no functional changes upstream.**

### Facts found

| Fact | Source | Settles or changes |
| --- | --- | --- |
| No field for loads. | schema | Q09 → Q68 |

### Follow-up questions

| # | Question | Assumption taken | Depends on it | Owner action |
| --- | --- | --- | --- | --- |
| Q65 **RESOLVED** | Design for release 0.4.0 or 0.3.4? | 0.4.0. | upload | Decide. |
**Resolved 2026-11-22 (Round 3):** 0.4.0 is deployed.

| Q66 | Should the plan keep a `code` field? | Yes. | 02 | Confirm. |
Confirmed.
**Confirmed 2026-11-23** (live session): as written.
- with a list item the owner added
| Q67 | Effort fields. | Leaf sums. | 04 | Confirm. | Summing happens only in the app. |

## Round 3 (2026-11-22): status

### Status of earlier rows

| # | State now | Why |
| --- | --- | --- |
| Q05 | resolved | deployed |

### Round 3 rulings (owner, 2026-11-23)

Recorded by the controller session. Q66 is now a ruling.

- **Q08.** Confirmed: the store keeps it in memory
  until the app restarts.
- **Q01 to Q02.** Confirmed as assumed.
- **New, separate small build: a test.** Stays in the intro.
- **Q99 confirmed.** No such question; stays in the intro.

## Round 17 (2026-11-29): screens-a design gaps

Rows from the review of screens-a.

| Q | Question | Assumption | Affects | Owner action | Answer |
| --- | --- | --- | --- | --- | --- |
| Q192 | The threshold has no default. | 80 %. | `ui/strip-model.ts` | Confirm, or name another default. | 85 % please |
| Q193 | A page reload loses the notice. | Keep it. | 05 | Confirm. | |
