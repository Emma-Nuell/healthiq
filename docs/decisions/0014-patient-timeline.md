# 0014. Combined patient timeline

- Status — Accepted for M4
- Date — 2026-11-26
- Approval — Owner approved the combined timeline in newest-first order with facility labels and server-side pagination
- Requirements — API-01, UI-02, DATA-05

Return one timeline for the active HealthIQ patient and all linked source patient records. Interleave encounters, observations, medication dispenses, and appointments. Order entries newest first by the visit, measurement, dispense, or scheduled appointment date. Each entry includes its type and original facility. Clinical dates establish the order even when an observation arrived late.

Paginate on the server and allow the client to request older entries. Use a deterministic tie-breaker so entries on the same day have a stable order between pages. Active and previously issued HealthIQ IDs resolve to the same timeline. [Earlier ID lookup](0006-keep-earlier-patient-ids-searchable.md), [clinical schema](../architecture/clinical-schema.md)

Verify date ordering across event types, a late observation, entries on the same date across multiple pages, and facility attribution following a confirmed match.
