# 0008. Durable upload storage and MySQL import jobs

- Status — Accepted
- Date — 2026-11-26
- Approval — Owner authorized M3 with local storage for development and R2 as the preferred storage for a future Render deployment
- Requirements — BE-01, BE-06, DATA-06, CASE-04

Stream each original upload to a private local folder and compute SHA-256 as the bytes arrive. Publish the completed file by its hash before queuing it. MySQL records the file metadata and one job for each combination of source identifier, record type, format, and hash. An exact upload replay returns the original job ID. A separate worker can read the complete file through the same storage interface.

Use MySQL row locks to claim work. Each attempt gets a lease and a claim token. In one transaction per batch, write clinical records, persist row errors, and advance the checkpoint while holding the job row lock. A replacement worker reopens and parses the file through the last committed record ordinal. It resumes at the first uncommitted record. Claims expire after 30 seconds, and workers renew them during long scans. Retryable failures have bounded retry attempts and delays. A malformed source file fails the job and retains progress from any earlier committed batches.

Same-record replays across jobs are counted as skipped. Conflicting records are recorded for review. A repeated observation ID within one job is rejected, including when its earlier appearance was skipped because another import already stored the identical observation. Patient identity review is handled separately during M4.

CSV and JSON array parsing retain a bounded record and at most 500 validated records with their batched SQL lookups. The worker does work proportional to the bytes it reads plus the indexed database operations for each batch. A retry reads the saved prefix again to find the exact record boundary. A file published just before a failed job registration remains reusable by hash. Automatic orphan cleanup and the R2 implementation are deployment work.

Verify two simultaneous submissions of the same 50,000-row file, an interrupted worker, and reconciliation of processed, inserted, skipped, and rejected rows. [MySQL locking reads](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)
