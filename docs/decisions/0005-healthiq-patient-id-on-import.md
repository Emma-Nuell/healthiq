# 0005. Assign a HealthIQ patient ID on first import

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner approved a HealthIQ patient ID for every imported patient
- Requirements — DATA-03, BE-02, API-01, UI-02

Give each new, valid source patient a HealthIQ patient ID on first import. An idempotent reimport of the same source identity reuses its existing patient association. Keep the supplied `patient_source_id` and facility-scoped `local_patient_id` for source attribution.

Assigning the ID immediately gives unmatched patients the same lookup and timeline identifier as patients who have gone through review. Use the HealthIQ ID for exact dashboard lookups and the patient timeline route. A confirmed match can link two source identities to one active patient ID. Earlier IDs still resolve to the active patient. [Human review policy](0004-human-review-for-patient-matches.md), [earlier ID lookup](0006-keep-earlier-patient-ids-searchable.md), [patient search](0013-patient-search.md)

Verify that a first import assigns an ID, that replaying the same source identity still resolves to the same patient, and that the dashboard can open a timeline by its active HealthIQ ID.
