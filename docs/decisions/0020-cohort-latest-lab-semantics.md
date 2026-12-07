# 0020. Latest lab result in a cohort

- Status — Accepted for M5
- Date — 2026-12-01
- Approval — Owner approved selecting the latest accepted result inside a supplied date window
- Requirements — DATA-05, BE-03, CASE-03

For each active patient and selected test code, consider accepted observations across the patient's linked source records. A supplied date window limits eligible rows by clinical date, with both endpoints included. A condition without a window uses observations through the reference date. The benchmark reference date is `2026-11-01`.

Order the eligible rows by `observed_at` descending and then by `observation_id` descending in lexicographic order. Select the first row, then apply the value comparison. If there is no eligible row, the condition is false.

Ranking all dates first and then checking the window would answer whether a patient's most recent result occurred in that window. The chosen rule answers what their most recent result was during the window. For a January value of 8.4 and a February value of 6.8, a January-only condition evaluates 8.4. A condition through February that requires a value of at least 8 fails because its selected row is 6.8.

Verify the public out-of-order and tied-date cases, both window bounds, a missing result, and a newer result that fails the value comparison while an older one passes it. [Public acceptance cases](../../tests/public_acceptance_cases.json) · [Date conventions](../requirements.md#source-data-and-generator)
