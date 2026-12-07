# 0016. Cross-facility blocking rules for match candidates

- Status — Accepted for M4
- Date — 2026-11-26
- Approval — Owner approved the surname and birth-year rule and the contact-token rule
- Requirements — BE-02, CASE-02

Compare source records from different facilities when at least one of these rules holds.

- The records have the same normalized surname and the same known birth year.
- The records have the same non-blank contact token.

For blocking, trim surrounding whitespace and compare surnames without regard to letter case. Use the contact token as an opaque value after trimming surrounding whitespace. A missing value cannot satisfy a rule that uses that field. A pair admitted by both rules is scored once. Preserve the original fields for the reviewer.

Verify that John and Jon Adebayo share a block, a shared contact token admits a pair with differing surnames, and blanks alone cannot generate candidates. Measure how many cross-facility pairs each rule produces. The owner will design the scoring and edit-distance logic after reviewing these checks. [Requirements checklist](../requirements.md)
