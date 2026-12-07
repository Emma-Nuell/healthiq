# 0018. Reviewer-triggered match scans

- Status — Accepted for M4
- Date — 2026-11-27
- Approval — Owner approved reviewer-triggered background scans, pending candidate updates on reruns, and preserving reviewed decisions
- Requirements — BE-02, UI-04, CASE-02

Reviewers start a scan after importing the relevant sources. A persistent MySQL run lets a worker perform the scan independently of the request that started it. One run can be active at a time. A lease and claim token allow a replacement worker to resume from the last committed page. Workers read indexed blocks in bounded pages and use a unique ordered pair of source IDs to deduplicate results.

Reruns can update scores, evidence, and eligibility of pending pairs. Confirmed and rejected decisions are retained with the reviewer, timestamp, reason, and evidence reviewed. Changes to HealthIQ identity links require a separate review transaction. An import committed during a scan may need the next run to be covered in full.

Build accounts, patient search, and timelines first. Verify review and scan behavior with deterministic test pairs while the owner develops the name scorer. The scan endpoint returns an explicit configuration error until that scorer is connected. [Blocking rules](0016-match-candidate-blocking.md), [scoring policy](0017-match-scoring-signals.md)
