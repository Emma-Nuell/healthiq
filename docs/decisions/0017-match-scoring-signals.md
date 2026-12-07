# 0017. Evidence for patient match scoring

- Status — Trial scoring accepted for M4
- Date — 2026-11-27
- Approval — Owner approved the starting signals, the expected pair ranking, testing a trial cutoff of 60, and the birth-date conflict exception
- Requirements — BE-02, UI-04, CASE-02

For pairs admitted by blocking, matching full dates of birth and matching non-blank contact tokens each add evidence. Similar names add evidence based on the owner's string similarity design. A conflicting full date of birth lowers the score and is visible to the reviewer. Missing values contribute neither a bonus nor a penalty.

A read-only check of the supplied records confirmed that John and Jon Adebayo qualify under both blocking rules and agree on full date of birth and contact token. The hard negative qualifies under neither rule. These records demonstrate candidate selection and deduplication. Add examples where both pairs qualify but their evidence points in different directions before choosing weights or a cutoff.

## Required ranking example

| Pair | Evidence |
| --- | --- |
| A | Similar names, matching full dates of birth, and a missing contact token |
| B | Identical names and a shared contact token with conflicting full dates of birth |

Use cross-facility records that pass blocking for both pairs. Pair A should score higher because its available evidence agrees, while Pair B contains a birth-date contradiction.

## Trial arithmetic

Test name points up to 40, split evenly between first name and surname (up to 20 points each). Full birth-date agreement adds 40, birth-date conflict subtracts 40, and a shared non-blank contact token adds 20. Missing fields contribute zero. The trial standard-review cutoff is inclusive at 60.

| Candidate | Example name points | Birth date | Contact | Total | Meets 60 |
| --- | ---: | ---: | ---: | ---: | --- |
| John and Jon Adebayo | 30 | +40 | +20 | 90 | Yes |
| Pair A | 30 | +40 | 0 | 70 | Yes |
| Pair B | 40 | −40 | +20 | 20 | No |
| Same name and contact, missing birth date | 40 | 0 | +20 | 60 | Yes |
| Just below cutoff | 39 | 0 | +20 | 59 | No |

Checked these sums and cutoff outcomes. Name points here are inputs to the examples. The owner will implement the name similarity calculation and validate the scale against labeled pairs.

## Birth-date conflict review

With these trial weights, a birth-date conflict caps the total at 20. A cross-facility pair admitted by blocking can still enter review if both records have the same full name after cleanup and the same non-blank contact token. Flag the conflicting dates and rank the pair below standard candidates while keeping its calculated score. Verify that Pair B enters flagged review and Pair A enters standard review under the trial scale. [Blocking decision](0016-match-candidate-blocking.md), [public acceptance cases](../../tests/public_acceptance_cases.json)
