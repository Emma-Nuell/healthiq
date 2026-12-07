# 0002. MySQL access and SQL migrations

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner approved M1 as proposed
- Requirements — SYS-01, API-02, SUB-01

Use a bounded `mysql2/promise` pool for database access, with an explicit runtime query against MySQL for readiness. Date-only fields can be read without conversion to JavaScript timestamps. Write versioned SQL migrations and apply them through a separate command. The runner holds a MySQL session lock per database and verifies the ordered history and checksums before applying changes.

A migration framework would provide more lifecycle commands and add a dependency. Direct SQL makes the assessment's DDL and later tuning decisions easy to inspect. MySQL can commit DDL separately from the migration ledger, so the runner records a pending entry before running each post-bootstrap migration and blocks when a previous outcome needs reconciliation. Verify initial apply, repeat apply, and database failure behavior on isolated fixtures. [MySQL advisory locks](https://dev.mysql.com/doc/refman/8.4/en/locking-functions.html), [MySQL implicit commits](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html)
