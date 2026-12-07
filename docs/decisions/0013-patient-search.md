# 0013. Patient search by HealthIQ ID, name, and facility

- Status — Accepted for M4
- Date — 2026-11-26
- Approval — Owner approved name search and a facility filter alongside exact HealthIQ ID lookup
- Requirements — API-01, UI-02

Allow exact searches by active or earlier HealthIQ ID. Search patient names across the linked facility source records. Offer a facility filter based on the facilities represented in those source records. Return one active patient per result even when more than one source record matches.

For example, once a human reviewer confirms the John and Jon match, either source name can find the same active patient. Exact search by either previously issued HealthIQ ID also opens that patient. The result retains links to the original facilities for attribution. [Earlier ID lookup](0006-keep-earlier-patient-ids-searchable.md)

Verify current and earlier IDs, searches using both linked names, facility filtering, and deduplication of results.
