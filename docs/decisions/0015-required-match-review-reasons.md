# 0015. Require a reason for match review decisions

- Status — Accepted for M4
- Date — 2026-11-26
- Approval — Owner approved a required reason for confirmation and rejection
- Requirements — BE-02, API-02, UI-04, CASE-02

Require a short, non-blank reason on both Confirm and Reject. Record the candidate, outcome, reason, reviewer account ID, and decision time. Verify the reviewer’s current permission in the transaction that saves the decision and applies any identity link changes.

A confirmation can link the facility source records under one active HealthIQ patient. A rejection closes the candidate and preserves the current grouping. The decision record explains why either outcome occurred. [Human review policy](0004-human-review-for-patient-matches.md), [write authorization](0012-jwt-access-tokens.md)

Verify that a blank reason prevents a decision and leaves patient links intact. Exercise both outcomes and check their saved reviewer, timestamp, and rationale.
