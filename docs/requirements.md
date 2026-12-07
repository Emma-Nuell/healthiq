# HealthIQ requirements checklist

The [technical assessment](../HealthIQ_Developer_Technical_Assessment.docx) (`TA`) and [data specification](../HealthIQ_Data_Specification_for_Developer.docx) (`DS`) are authoritative. The [package README](../README.md), [dataset manifest](../data/dataset_manifest.json), and [public acceptance fixture](../tests/public_acceptance_cases.json) supply reproducible examples. Use the IDs below to trace milestones and evidence. Check off an item once its implementation and verification are recorded.

## Scope and technical constraints

- [x] **SYS-01 · TA brief, §§1–2, 8–9; DS purpose/confidentiality.** Build an Express/Node.js API, MySQL 8 relational store, and React UI with live API results. This repository requires React with TypeScript and prefers backend TypeScript. Sustain millions of records while preserving correctness, recoverability, and traceability. [Architecture](architecture/overview.md#implemented-architecture) · [Live API verification](implementation-plan.md#m7-react-workspace-verification) · [Full-scale measurements](benchmark.md#measured-results)
- [x] **SYS-02 · TA boundary, §§2, 6, 9; DS validation/submission.** Use exclusively synthetic records. Clinical rules, observations, thresholds, and placeholder medications are simulations. Never present outputs as clinical diagnoses, treatment recommendations, or real clinical advice. Preserve supplied files unchanged. Track provenance, rejected records, background jobs, audit events, and incremental aggregates explicitly. [Source provenance and data model](architecture/clinical-schema.md#source-provenance) · [Import verification](implementation-plan.md#m3-import-verification) · [Simulation and refresh verification](implementation-plan.md#m6-monitoring-and-analytics-verification)
- [x] **SYS-03 · TA §§6, 8–9, 11–12.** Independently implement and explain string similarity including edit distance, interval merging, and cohort expression logic including SQL compilation. Infrastructure libraries for CSV parsing, validation, charts, testing, and data access are allowed. Explain time and space complexity, record identifiers, clinical timestamps, date boundaries, and failure recovery. [Algorithm notes](implementation-plan.md#core-algorithms-and-boundaries) · [Import recovery](implementation-plan.md#m3-import-verification). Walkthrough rehearsal is tracked under SUB-03.

## Source data and generator

- [x] **DATA-01 · TA §3; DS “Provided materials,” “Full-scale generator,” and submission.** Preserve the six CSVs and manifest. Supply a small deterministic fixture for unit tests and a seeded, reproducible Node.js CLI for full-scale load testing. Make duplicate and corruption rates configurable and generate without retaining all records in memory. Document the seeds, exact counts, anomaly settings and counts, schema assumptions, and date ranges. The patient target counts source rows. The generated underlying-person count depends on the duplicate rate. [Generator commands](../README.md#generate-synthetic-datasets), [verification](implementation-plan.md#m2-generator-verification)

| Entity | Supplied development sample | Full-scale target |
| --- | ---: | ---: |
| Facilities | 30 | 30 |
| Patient source rows | 1,000 | 250,000 |
| Distinct simulated people | 950 | Depends on duplicate rate |
| Encounters | 8,000 | 2,000,000 |
| Observations | 32,000 raw, 31,360 valid, 640 invalid | 8,000,000 |
| Medication dispenses | 4,000 | 1,000,000 |
| Appointments | 2,800 | 700,000 |
| Total source records, excluding the simulated person subtotal | 47,830 | 11,950,030 (approximately 12 million) |

- [x] **DATA-02 · TA §3; DS “Required data-quality patterns.”** Generate and document missing fields, naming variants, duplicate identifiers, inconsistent dates, out-of-order encounters, overlapping medication supplies, and the following supplied pattern targets. The seeded manifest describes the development sample. [Generator commands](../README.md#generate-synthetic-datasets), [verification](implementation-plan.md#m2-generator-verification)

| Pattern | Development specification | Required handling |
| --- | --- | --- |
| Extra alias rows | 5% of total source patient rows, 50 in the manifest | Score for human review, with no automatic merge |
| Missing optional contact | 10% of source patients, 100 in the manifest | Preserve blanks without fabricated defaults |
| Conflicting alias demographics | 3% of source patients, 30 in the manifest | Investigate DOB or sex discrepancies and flag uncertainty |
| Late or backfilled observations | 10% deliberately delayed by at least 30 days, 3,200 in the manifest | Use clinical date for latest-result evaluation |
| Overlapping dispenses | 15% deliberately overlap another supply, 600 in the manifest | Merge inclusive supply intervals per medication |
| Invalid observations | 2%, 640 in the manifest | Record rejects and retain valid observations |

- [x] **DATA-03 · DS “Data dictionary”; package README.** Support the UTF-8, comma-delimited source CSVs with headers and ISO dates (`YYYY-MM-DD`). Preserve this source contract through validation and normalization. [Source contract](../backend/src/imports/contract.ts) · [Import reconciliation](implementation-plan.md#m3-import-verification)

| Source | Fields | Identifiers, references, and rules |
| --- | --- | --- |
| `facilities.csv` | `facility_id, facility_name, region, facility_type` | Unique `facility_id` (`F001`–`F030`) |
| `source_patients.csv` | `patient_source_id, facility_id, local_patient_id, first_name, last_name, date_of_birth, sex, phone_token, source_created_at` | Unique source identity and facility-scoped `local_patient_id`. Blank `phone_token` is valid. |
| `encounters.csv` | `encounter_id, patient_source_id, facility_id, encounter_at, encounter_type, received_at` | Links to the source patient. Encounter facility must match that row. |
| `observations.csv` | `observation_id, encounter_id, test_code, value_numeric, unit, observed_at, received_at` | Links to an encounter. Reject invalid rows individually. |
| `medication_dispenses.csv` | `dispense_id, patient_source_id, facility_id, medication_code, dispense_date, days_supply, received_at` | `days_supply > 0`. Periods may overlap. |
| `appointments.csv` | `appointment_id, patient_source_id, facility_id, scheduled_at, status, completed_at` | Status is `MISSED`, `COMPLETED`, `SCHEDULED`, or `CANCELLED`. A completed date is allowed only for `COMPLETED`. |

- [x] **DATA-04 · DS “Controlled observation codes and units.”** Validate test codes and exact units. Preserve the simulation-only ranges for generator assumptions and documentation. The specified reject rules are listed under `DATA-06`. Use placeholder medication codes `SYN_MED_A`, `SYN_MED_B`, and `SYN_MED_C`. [Import validation](../backend/src/imports/validate.ts) · [Generator verification](implementation-plan.md#m2-generator-verification)

| Observation code | Exact unit | Simulation-only value range |
| --- | --- | --- |
| `HBA1C` | `%` | 4.7–10.8 |
| `HIV_VL` | `copies/mL` | 0–1250 |
| `CREAT` | `mg/dL` | 0.4–2.3 |
| `HGB` | `g/dL` | 8.0–16.3 |
| `GLU_FAST` | `mg/dL` | 65–215 |
| `SYS_BP` | `mmHg` | 95–180 |

- [x] **DATA-05 · DS “Dates and evaluation conventions.”** Use the fixed benchmark reference date `2026-11-01` as a timezone-independent `DATE`. Date ranges are inclusive unless an endpoint defines otherwise. A supply of N days covers dispense date through dispense date + (N−1). Choose the latest accepted laboratory row by greatest `observed_at`, then lexicographically greatest `observation_id`. Count a reported missed appointment only when status is `MISSED` and `scheduled_at` is on or before the reference date. “No visit within 120 days” includes a patient with no encounter or a last encounter strictly older than 120 days. An encounter exactly 120 days earlier does not qualify. [Latest lab verification](implementation-plan.md#m5-latest-lab-cohort-verification) · [Date boundary verification](implementation-plan.md#m5-demographic-rules-and-coverage-verification)
- [x] **DATA-06 · DS “Validation rule set.”** Reject observations with an absent or non-finite/unparseable `value_numeric`, a unit that differs from the exact code unit, an `observed_at` after `2026-11-01` for the benchmark, an unknown `test_code`, a duplicate `observation_id`, or an unknown encounter reference. Continue processing valid rows. Record row-level reason, source file, and source record ID. Use stable source identifiers and uniqueness constraints so submission and retry do not double-count. [Import verification](implementation-plan.md#m3-import-verification)

## Backend modules and schema

| ID and source | Required behavior and reasoning to show |
| --- | --- |
| ☑ **BE-01 · TA §4.1; DS validation/submission** | Accept CSV and JSON uploads as bounded-memory streams. Validate and normalize, write in batches, record row errors, and make imports restart-safe and idempotent. Explain chunking, hashing, batching, backpressure, memory bounds, complexity, recovery, and count reconciliation. [Storage and jobs](decisions/0008-import-storage-and-jobs.md) |
| ☑ **BE-02 · TA §4.2; DS “Patient matching requirement”** | Normalize incomplete or inconsistent names, DOBs, and other identifiers. Block and index candidates across facilities, avoid O(n²) all-pairs comparisons, score with an implemented edit-distance method and demographic features, and expose evidence and review decisions. The exports do not reveal canonical identity and no threshold is prescribed. Justify threshold, precision and recall trade-offs, conflicts, and limits of the score. [Match scorer verification](implementation-plan.md#m4-match-scorer-verification) |
| ☑ **BE-03 · TA §4.3; DS date conventions** | Persist and execute configurable AND/OR expression groups over demographics, latest laboratory values, appointments, and visit histories. Return record counts and paginated results. Explain expression trees, set operations, temporal semantics, parameterized SQL compilation, and cost-aware filters. [Compiler walkthrough](implementation-plan.md#cohort-compiler-walkthrough) · [Verification](implementation-plan.md#m5-demographic-rules-and-coverage-verification) |
| ☑ **BE-04 · TA §4.4; DS date conventions** | Count unique covered days per medication inside a reporting window. Handle overlaps, gaps, refills, repeats, and both reporting boundaries. Explain sorting, interval merging, and inclusive/exclusive conventions. [Coverage verification](implementation-plan.md#m5-demographic-rules-and-coverage-verification) |
| ☑ **BE-05 · TA §4.5** | Configure monitoring rules for repeated observations and time windows. Calculate rolling metrics over clinically ordered observations. Produce reviewable, deduplicated alerts with a traceable explanation of triggering facts. Explain sliding windows and incremental state updates. [Monitoring verification](implementation-plan.md#m6-monitoring-and-analytics-verification) |
| ☑ **BE-06 · TA §4.6** | Use a persistent MySQL-backed job table or justify an alternative. Implement atomic claims, concurrent workers, retries, progress tracking, crash recovery, safe reprocessing, and incremental daily or facility aggregates. Explain isolation, concurrency control, and idempotency. [Refresh queue](decisions/0022-monitoring-refresh-queue.md) · [Verification](implementation-plan.md#m6-monitoring-and-analytics-verification) |
| ☑ **BE-07 · TA §6; DS submission** | Document entity relationships, normalization, uniqueness, foreign keys, composite indexes, and relevant query plans including indexes used in cohorts. [Clinical and derived tables](architecture/clinical-schema.md) · [Measured query plans](benchmark.md#query-plans) |

## API and frontend

- [x] **API-01 · TA §7.** Implement the complete minimum API below. Add supporting operations where required for UI behavior. Define those additional routes, response contracts, and authorization before implementation. [API usage](../README.md) · [React verification](implementation-plan.md#m7-react-workspace-verification)

| Method | Path |
| --- | --- |
| POST | `/api/imports` |
| GET | `/api/imports/:id` |
| GET | `/api/patients` |
| GET | `/api/patients/:id/timeline` |
| GET | `/api/patients/match-candidates` |
| POST | `/api/cohorts/execute` |
| GET | `/api/cohorts/:id/results` |
| GET | `/api/analytics/facilities` |
| GET | `/api/analytics/trends` |
| GET | `/api/alerts` |
| PATCH | `/api/alerts/:id` |
| GET | `/api/jobs/:id` |

- [x] **API-02 · TA §§7, 9.** Authenticate callers, apply role-based authorization, validate input, return consistent errors, parameterize SQL, audit actions, document a pagination convention, and use environment configuration with secrets outside source control. [API conventions](../README.md#patient-and-match-review-apis) · [Account and role verification](implementation-plan.md#m4-patient-apis-and-review-infrastructure-verification) · [Environment template](../backend/.env.example)

| ID and source | Screen and required behavior |
| --- | --- |
| ☑ **UI-01 · TA §5** | Population dashboard with facility comparisons, time-series indicators, reporting completeness, and server-side filters. |
| ☑ **UI-02 · TA §5** | Patient longitudinal viewer with chronological encounters, labs, medications, and visits across facilities. |
| ☑ **UI-03 · TA §5** | Cohort builder with AND/OR groups, date and value filters, saved definitions, paginated results, and CSV export. |
| ☑ **UI-04 · TA §5** | Match review showing duplicate candidates, evidence, scores, and controls for recording review decisions. |
| ☑ **UI-05 · TA §5** | Import and job monitor with progress, accepted/rejected rows, current state, errors, and retry history. |
| ☑ **UI-06 · TA §5** | Alerts view with filtering, inspection, and acknowledgement of analytical alerts. |
| ☐ **UI-07 · TA §§5, 10** | For the screens, show loading, empty, error, and success states. Use live results, server-side filters, and pagination. Avoid loading millions of rows in the browser. The owner verified signed-in browser access. Cohort and import browser workflows remain open. [Render and API checks](implementation-plan.md#m7-react-workspace-verification) |

## Compulsory automated cases

Automation should consume or cross-check the [public cases](../tests/public_acceptance_cases.json). State identifier, time, and boundary assumptions in the tests and walkthrough.

| ID and source | Expected result |
| --- | --- |
| ☑ **CASE-01 · TA §8A; MED-001** | `SYN_MED_A` covers 2025-01-01 to 2025-01-30 (30 days) and 2025-01-20 to 2025-02-10 (22 days). The inclusive window 2025-01-01 to 2025-02-28 contains 41 distinct covered days instead of the summed 52. Add edge cases for gaps, refills, repeats, and window clipping. [Coverage tests](../backend/tests/unit/count-days-covered.test.ts) |
| ☑ **CASE-02 · TA §8B; DUP-001, DUP-002** | `SP000001` John Adebayo and `SP000951` Jon Adebayo (both DOB 1990-05-12) are a strong, high-priority review candidate pair. `SP000002` John Adebayor (DOB 1982-11-03) is the similarly named hard negative. Verify the expected candidate outcome and that the hard negative is never automatically merged. Explain the score and its limits. [Public pair results](implementation-plan.md#m4-match-scorer-verification) |
| ☑ **CASE-03 · TA §8C; LAB-001, LAB-002; DS date conventions** | `T1` 2025-03-20 at 8.4, `T2` 2025-01-10 at 7.2, and `T3` 2025-02-15 at 6.8 arrive in that order. Latest is `T1` at 8.4. On 2025-03-20, `O00000123` at 7.1 and `O00000124` at 7.5 tie on date. Select `O00000124` at 7.5. Verify rejected records cannot win. [Cohort integration test](../backend/tests/integration/cohorts.test.ts) |
| ☑ **CASE-04 · TA §8D; ING-001; DS submission** | Submit the same 50,000-record source file twice simultaneously under a common source identifier. Verify one logical import effect, no duplicate clinical records, no lost rows, truthful job outcomes, and recovery after interrupting a worker. Retries preserve counts. [Import verification](implementation-plan.md#m3-import-verification) |
| ☑ **CASE-05 · DS public cases; VAL-001, VAL-002** | On 2025-08-01, reject `HBA1C` with blank value and unit `%` with `MISSING_NUMERIC_VALUE`. Reject `CREAT` with value 1.2 and unit `mmHg` with `UNIT_NOT_ALLOWED_FOR_CODE`. Verify the row-level ledger and continuing import. [Import verification](implementation-plan.md#m3-import-verification) |

## Evidence and submission

- [x] **EVID-01 · TA §9; DS submission.** Import and process the full synthetic target dataset. Measure peak memory, throughput, and end-to-end duration. Record environment specifications, exact database version, test data volume, bottlenecks, and p50/p95 API latency. [Full-scale import and API benchmark](benchmark.md#measured-results) · [Refresh measurement boundary](benchmark.md#remaining-background-work)
- [x] **EVID-02 · TA §§6, 9; DS submission.** Run `EXPLAIN ANALYZE` for at least three important queries, include cohort query evidence, and show how indexes affect measured plans. [Plan comparison](benchmark.md#query-plans) · [Raw execution plans](benchmark-plans.txt)
- [x] **EVID-03 · TA §§8–9; DS submission.** Verify stable job state and correct results with multiple concurrent workers. Validate incremental analytics against a full recalculation on a deterministic fixture. Automate unit, integration, and concurrency tests for expected and failure paths. [Refresh verification](implementation-plan.md#m6-monitoring-and-analytics-verification)
- [ ] **SUB-01 · TA §11; DS submission.** Submit a Git repository with source and setup steps for both services, an environment template, MySQL schema/migrations/indexes, reproducible seed/generator scripts, and instructions to run automated tests. Local sign-in uses a bootstrap administrator. This workspace copy has no Git metadata. Record the submission repository after handoff. [Local setup](../README.md#local-development) · [Setup verification](implementation-plan.md#submission-setup-verification)
- [ ] **SUB-02 · TA §§10–12.** Deliver the working API and UI, an architecture diagram and algorithm write-up, performance reports and execution plans, concurrency and recovery evidence, a short recording or live demonstration, and known limitations/future improvements. The written evidence is linked from the [README](../README.md). The recording or live demonstration remains open.
- [ ] **SUB-03 · TA §12.** Prepare to explain a matching decision, demonstrate an interval coverage edge case, implement or reason through a new cohort rule, and discuss optimization of an intentionally slow SQL query.

The assessment suggests Week 1 for schema, generator, streaming imports, jobs, and patient APIs, Week 2 for matching, cohorts, coverage, and monitoring, and Week 3 for frontend integration, aggregate optimization, tests, benchmarks, and documentation. See the [implementation plan](implementation-plan.md) for dependency and acceptance gates.

| Evaluation area · TA §12 | Weight |
| --- | ---: |
| Algorithm design and correctness | 30% |
| MySQL schema and SQL optimization | 20% |
| Large-data performance | 15% |
| Concurrency and reliability | 15% |
| Backend API architecture | 10% |
| React frontend and usability | 5% |
| Testing and documentation | 5% |
| Total | 100% |
