# 0004. Human review for patient matches

- Status — Accepted
- Date — 2026-11-25
- Approval — Owner confirmed that the system flags potential matches and a human reviewer decides whether the records belong to the same person
- Requirements — BE-02, UI-04, CASE-02, SYS-02

## Decision

Automated matching creates a review candidate with evidence and a score. The review outcome governs how the source identities are represented in patient-level results.

| Review outcome | Patient-level results |
| --- | --- |
| Pending | Leave the existing patient grouping in place. The candidate appears in the review queue. |
| Confirmed | Link the source identities to the same patient. Count them together in patient-level results and present a combined timeline. |
| Rejected | Leave the existing patient grouping in place. Close the candidate and retain the review decision for audit. |

Each encounter remains traceable to its original facility and source patient record after a confirmed match. The logical patient grouping can change while the original clinical record keeps its source link. Both review outcomes require a recorded reason. [Required review reasons](0015-required-match-review-reasons.md)

## Verification

Use the public John Adebayo and Jon Adebayo case to verify that creating a candidate leaves patient counts unchanged. Exercise confirmation and rejection separately. Check that confirmation combines the timeline and that each encounter still resolves to its original source. Check that rejection removes the candidate from the pending review queue and leaves the patient results separate.

The entity model review covers the proposed database constraints and clinical provenance. [Patient ID assignment](0005-healthiq-patient-id-on-import.md), [earlier ID lookup](0006-keep-earlier-patient-ids-searchable.md), [clinical schema proposal](../architecture/clinical-schema.md)
