# 0006. Keep earlier HealthIQ patient IDs searchable

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner approved keeping earlier HealthIQ patient IDs searchable after a confirmed match
- Requirements — BE-02, API-01, UI-02, UI-04

## Decision

After a confirmed patient match, exact lookup by either previously issued HealthIQ ID resolves to the same active patient. Return the active ID and one patient result. The dashboard can indicate that the search matched a previous ID. Existing timeline links resolve to the active patient's combined timeline and use the same authorization checks as an active ID.

Earlier IDs stay in the review history. Patient lists and counts use the active patient. Retaining earlier IDs preserves links and IDs copied from exports, and requires keeping their references current when another review changes the active ID.

## Verification

Confirm a match between patients with different IDs. Verify that both IDs resolve to one active patient through exact lookup and the timeline. Verify original source attribution on the combined timeline, one patient in the list, and continued resolution after a second confirmed match.

The storage model, survivor selection, and SQL constraints are in the [clinical schema](../architecture/clinical-schema.md).
