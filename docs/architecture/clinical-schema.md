# Clinical schema

The source tables preserve the facility identifiers and clinical records. Derived tables hold workflow state, review decisions, and analytical results. [MySQL migrations](../../backend/migrations) · [Clinical schema decision](../decisions/0007-clinical-schema-and-provenance.md)

## Identity and clinical records

| Table | What a row represents | Keys and relationships |
| --- | --- | --- |
| `facilities` | One source facility | Primary key `facility_id`. |
| `patients` | One issued HealthIQ ID | Primary key `patient_id`. An optional self-reference points an earlier ID directly to the active patient. Active rows have an empty reference. |
| `source_patients` | One facility's patient record | Primary key `patient_source_id` under the supplied contract. Unique pair `(facility_id, local_patient_id)`. Foreign keys to the facility and its currently assigned HealthIQ patient. Keep source demographics and optional contact on this record. |
| `encounters` | One clinical visit | Primary key `encounter_id` and foreign key to the source patient. Validate that the encounter's facility matches the source patient's facility at ingestion. The normalized encounter's facility follows from that link. |
| `observations` | One accepted measurement | Primary key `observation_id` and foreign key to the encounter. Preserve the observation date and received date. Match the test code and unit, and reject invalid records to the error ledger. |
| `medication_dispenses` | One supply event | Primary key `dispense_id`. Keep its source patient and reported facility as foreign keys. Require positive `days_supply`. |
| `appointments` | One scheduled visit record | Primary key `appointment_id`. Keep its source patient and reported facility as foreign keys. Constrain the status to the supplied values. A completion date is permitted only for `COMPLETED`. |
| `source_files` | Metadata for a source file | Generated `source_file_id`, original filename, SHA-256 digest, and the time the metadata was recorded. |

The schema uses MySQL `DATE` for clinical dates. Binary UTF-8 collation preserves case and trailing spaces in identifier and unit comparisons and supports the lexicographic observation ID tie-breaker. The timeline and cohort plans use the encounter index on `(patient_source_id, encounter_at)` and the observation index on `(encounter_id, observed_at)` to narrow records through joins. The cohort benchmark also measured a candidate index that adds the test code to the lookup. [Date rules](../requirements.md#source-data-and-generator) · [Measured plans](../benchmark.md#query-plans)

## How a confirmed match changes the links

The first import creates a HealthIQ patient row and links the source patient to its generated numeric ID. On confirmation, the review transaction keeps the lower active HealthIQ ID, moves source links and earlier-ID references to it, and records the decision. The foreign key requires an existing target and the review transaction points references directly to an active patient.

The clinical foreign keys stay on their original source records. For example, if `H205` resolves to `H101`, the combined timeline can show an encounter from Jon's original facility through `encounters → source_patients → facilities`. There is no need to move the encounter when the HealthIQ patient association changes. [Human review policy](../decisions/0004-human-review-for-patient-matches.md), [patient ID on import](../decisions/0005-healthiq-patient-id-on-import.md), [earlier ID lookup](../decisions/0006-keep-earlier-patient-ids-searchable.md)

## Source provenance

All six source tables retain the supplied record ID and require a reference to file metadata. A positive record ordinal identifies the position within a source file. Import jobs link the stored original bytes to their source identifiers and SHA-256 digests. The reject ledger links rejected rows to the job and records the row ordinal, source record ID where available, and rejection code.

In the supplied fixture, primary identifiers and facility/local-patient pairs were unique, and all 8,000 encounters matched the source patient's facility. A rollback-only check inserted all 47,190 valid source rows, including 31,360 valid observations. Backend integration tests cover duplicate keys, missing foreign keys, exact units, clinical date ordering, and source attribution.

## Jobs and derived data

| Tables | Main keys and purpose |
| --- | --- |
| `import_jobs`, `import_attempts`, `import_errors` | A unique import identity combines source identifier, entity, format, and content digest. Attempts and errors link to their import job. Queue and lease indexes support claiming and resuming work. |
| `match_runs`, `match_candidates` | A unique active slot limits concurrent runs. One candidate represents each ordered pair of source patients. The review index covers status, eligibility, priority, score, and ID. |
| `cohort_definitions`, `cohort_runs`, `cohort_results` | Definitions belong to accounts and each run belongs to a definition. Results use a composite run and patient key for stable snapshot pagination. |
| `monitoring_rules`, `monitoring_alerts` | One alert per rule, patient, and clinical trigger date. Trigger evidence and acknowledgement details are retained. |
| `analytics_daily`, `refresh_queue`, `refresh_rule_backfills` | Daily totals use a facility and clinical date key. Pending work is deduplicated by kind, entity, and clinical date. Rule backfills have separate progress state. |
| `accounts`, `account_invitations`, `auth_sessions`, `auth_refresh_tokens`, `audit_events` | Named accounts carry permissions. Sessions track token rotation and revocation. The audit index supports retrieval by action type and target. |
