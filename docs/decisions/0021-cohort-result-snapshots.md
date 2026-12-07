# 0021. Cohort result snapshots

- Status — Accepted for M5
- Date — 2026-12-01
- Approval — Owner approved saving the results of each cohort execution
- Requirements — BE-03, UI-03

Each completed cohort execution saves a snapshot of its matching patient rows. Keep the count, pages, and CSV tied to that execution and use a deterministic row order. A fresh execution evaluates against current accepted records and reviewed patient links.

Live queries on each page or export would use less result storage. Imports or match reviews between requests could change membership and cause the count, pages, and CSV to disagree. Saving the result rows keeps the displayed and exported values consistent with the execution that produced them.

Verify this by changing relevant source records after a run. The original execution should still return the same count, ordered rows, and CSV. A fresh execution should reflect the changes. Use representative cohort sizes to evaluate storage, query cost, and export behavior before choosing retention and execution mechanics.
