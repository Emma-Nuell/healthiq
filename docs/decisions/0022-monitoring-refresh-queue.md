# 0022. Monitoring and analytics refresh queue

- Status — Accepted for M6
- Date — 2026-12-01
- Approval — Owner selected a MySQL background queue
- Requirements — BE-05, BE-06, EVID-03

Accepted observation, encounter, and appointment batches record their affected facility dates in the same transaction as the imported rows. Observations also queue the affected patient. Confirmed links queue both patient identities. Creating a monitoring rule queues a backfill that finds patients after the rule is committed. This covers observations that arrive while a rule is being created.

Refresh keys coalesce identical pending work. A worker claims a ready key using `FOR UPDATE SKIP LOCKED` and commits the recalculation and queue removal together. A concurrent write can enqueue the key again after that transaction. If a worker disconnects before commit, MySQL releases the lock and rolls back the result changes. Recoverable refresh failures are delayed and a key remains visible as failed after five unsuccessful attempts.

Refreshing during each import would make derived results visible at the same time as the source records. It would also keep imports waiting on rule evaluation and aggregate queries. Background work allows imports and refreshes to progress separately. During a backlog the API serves the most recently committed derived rows and exposes pending and failed counts.

Facility work recomputes one facility day from the accepted records. Patient work evaluates all configured rules over the currently linked observations. Alerts are unique by rule, active patient, and clinical trigger date. Reprocessing an acknowledged alert preserves the acknowledgement and the evidence reviewed. A patient merge archives the absorbed patient's alerts and queues the survivor.

Verify that a concurrent worker skips a locked key, that rollback releases it, and that repeated or late inputs leave the same totals as full recomputation. Compare work durations and import contention at representative scale before changing the queue granularity. [Refresh integration test](../../backend/tests/integration/refresh.test.ts)
