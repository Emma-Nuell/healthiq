# HealthIQ architecture and code walkthrough

HealthIQ takes synthetic clinical records from multiple facilities and makes them searchable, traceable, and usable for analysis. A facility can submit a file, see which records were accepted or rejected, and trace an accepted result back to its source. Reviewers can resolve potential duplicate identities. The app can then show a patient's combined timeline, run cohort filters, calculate unique medication coverage days, and refresh facility totals and simulation alerts.

For a first pass, read [the architecture](#1-architecture-and-repository-map), [the SQL primer](#2-sql-through-the-healthiq-data-model), and [the technical walkthrough](#12-presentation-and-technical-walkthrough). For a deeper pass, follow the code links in sections 3–10 and work the examples by hand. The [technical assessment](../HealthIQ_Developer_Technical_Assessment.docx), [data specification](../HealthIQ_Data_Specification_for_Developer.docx), and [requirements checklist](requirements.md) define what the presentation needs to demonstrate.

## 1. Architecture and repository map

```mermaid
flowchart LR
    Browser["React browser app"] <-->|"JSON, CSV, job IDs"| API["Express API via Vite proxy"]
    API <-->|"Queries and transactions"| MySQL[("MySQL 8")]
    Files["Synthetic facility exports"] -->|"CSV or JSON request body"| API
    API -->|"Stream file and compute digest"| Storage["Shared local upload directory"]
    Storage -->|"Read saved file"| Importer["Import worker"]
    Importer <-->|"Claim jobs and commit batches"| MySQL
    Matcher["Match worker"] <-->|"Read source records and save evidence"| MySQL
    Refresher["Refresh worker"] <-->|"Process dirty keys and save results"| MySQL
```

**React** owns screens and interaction state. **Express** owns HTTP routing, validation, authorization, and orchestration. **MySQL** stores the clinical records, work queues, and computed results. The **workers** are separate Node processes that poll MySQL. An import or match scan can continue after the request or browser session ends. Cohort execution currently does its SQL work during the HTTP request.

A useful route-reading sequence is screen component → `api()` → Express router → query or service function → SQL or algorithm. For background work, the router first stores a job, then a worker picks it up. The `src/http/server.ts` entry point builds the database pool and upload store, creates the routers, and passes them into `createApp()`. This lets integration tests use the same app factory with isolated database connections. [Server entry point](../backend/src/http/server.ts) · [Express app factory](../backend/src/http/app.ts) · [Architecture overview](architecture/overview.md)

| Where to look                                                    | Responsibility                                                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `frontend/src/App.tsx`, `api.ts`, and the screen components      | Routes, session state, HTTP calls, cached queries, forms, and rendering                              |
| `backend/src/http/`, `config/`, `db/`, and `auth/`               | Server setup, environment validation, database operations, accounts, permissions, and error handling |
| `backend/src/imports/` and `data-generator/`                     | File intake, validation, processing, and reproducible synthetic exports                              |
| `backend/src/patients/`, `matches/`, `coverage/`, and `cohorts/` | Identity, timeline, similarity, interval merging, and query compilation                              |
| `backend/src/monitoring/`, `refresh/`, and `analytics/`          | Rolling alerts, queued recomputation, and dashboard totals                                           |
| `backend/migrations/`, `backend/tests/`, and `docs/`             | Versioned schema, automated checks, design decisions, and performance evidence                       |

## 2. SQL through the HealthIQ data model

### Keys and relationships

Think of a table as a collection of records with a defined shape. A **primary key** identifies one row. A **foreign key** also requires the referenced row to exist. A **unique constraint** prevents duplicate values or duplicate combinations. For example, `(facility_id, local_patient_id)` must be unique together. Two facilities can issue the same local number independently. MySQL assigns numeric HealthIQ IDs when new source patients are imported. `AUTO_INCREMENT` handles concurrent inserts and can leave gaps. Use `COUNT(*)` to count the rows that match your query.

| Table                                  | What one row represents                 | Key relationship                                                                                                                                          |
| -------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `patients`                             | One issued HealthIQ ID                  | `merged_into_patient_id` points an earlier ID directly to the active ID after a confirmed match.                                                          |
| `source_patients`                      | One facility's record for a person      | Links to a facility and an active HealthIQ patient. Keeps source demographics and the facility's local ID.                                                |
| `encounters`                           | One recorded visit                      | Links to the source patient. The source patient supplies the encounter's facility.                                                                        |
| `observations`                         | One accepted lab or vital measurement   | Links to the encounter through `encounter_id`.                                                                                                            |
| `medication_dispenses`, `appointments` | One supply event or appointment         | Link to source patients and their reported facilities.                                                                                                    |
| `source_files`, `import_errors`        | One file's metadata or one rejected row | An imported record carries file ID and record ordinal, which starts at 1 for the first data row. A reject links to the import job and records the reason. |

```mermaid
erDiagram
    PATIENTS ||--o{ SOURCE_PATIENTS : links
    FACILITIES ||--o{ SOURCE_PATIENTS : supplies
    SOURCE_PATIENTS ||--o{ ENCOUNTERS : has
    ENCOUNTERS ||--o{ OBSERVATIONS : contains
    SOURCE_PATIENTS ||--o{ MEDICATION_DISPENSES : receives
    SOURCE_PATIENTS ||--o{ APPOINTMENTS : books
```

A patient starts with one linked facility record. A confirmed match can give the active HealthIQ ID several linked records. Clinical events still attach to their original facility records, so the timeline can show where a visit happened even after two identities are linked. This is an example of **normalization**. The relationship carries the information, so each observation can store the encounter ID and derive the patient and facility through joins. [Schema and provenance](architecture/clinical-schema.md) · [Source patient migration](../backend/migrations/0005_source_patients.sql) · [Observation migration](../backend/migrations/0007_observations.sql)

### Read a join one step at a time

This read-only query can be run against the imported sample in `healthiq_dev`. `FROM` names the starting table, `JOIN ... ON` describes which records connect, `WHERE` selects the observation, and `SELECT` names the columns you want back. The letters `o`, `e`, and `s` are table aliases.

```sql
SELECT o.observation_id, o.test_code, e.encounter_id,
       s.patient_source_id, s.facility_id, s.patient_id
FROM observations AS o
JOIN encounters AS e ON e.encounter_id = o.encounter_id
JOIN source_patients AS s ON s.patient_source_id = e.patient_source_id
WHERE o.observation_id = 'O00000001';
```

On the supplied sample this traces `O00000001` (`GLU_FAST`) to encounter `E0000001`, source patient `SP000951`, and facility `F010`. The `patient_id` column shows the HealthIQ ID that currently owns the source record. Think of `JOIN` as following a relationship and pulling fields from both sides into the query result.

Two concepts you'll see repeatedly are **`NULL`** and **`LEFT JOIN`**. `NULL` means a value is absent. Test it with `IS NULL`. A `LEFT JOIN` retains the row on the left when the right side has no match. This lets the timeline return an existing patient with zero events and the coverage endpoint return zero days for an existing patient with zero eligible dispenses. An ID that doesn't exist returns `404`. [Patient queries](../backend/src/patients/queries.ts) · [Coverage query](../backend/src/coverage/queries.ts)

### Indexes, transactions, and migrations

| SQL term                | How to read it in this repo                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Index**               | A separate structure MySQL can search to locate rows faster. The composite index `(encounter_id, observed_at)` lets the engine start with one encounter and narrow by date. Column order matters. More indexes also mean more work and storage for inserts.  |
| **Parameterized query** | In `connection.execute("... WHERE patient_id = ?", [id])`, SQL and data are passed separately. Values go into `?` placeholders. Operators and identifier choices come from validated enums or fixed code.                                                    |
| **Transaction**         | A group of statements that commit together. If a batch fails, a rollback cancels the changes in that transaction. The helper takes one pooled connection for the entire operation and uses `READ COMMITTED`.                                                 |
| **Row lock**            | `FOR UPDATE` takes a write lock on selected rows. Queue claims use `SKIP LOCKED` so a second worker can move past a job another worker is claiming.                                                                                                          |
| **Migration**           | A numbered SQL change to the database schema. The migration runner serializes execution and keeps version, checksum, and application state in `schema_migrations`. A pending entry needs inspection because MySQL can commit DDL separately from the ledger. |
| **Connection pool**     | A bounded set of reusable connections. Each process has its own pool. `SELECT 1` is the readiness check.                                                                                                                                                     |

[Database pool](../backend/src/db/mysql.ts) · [Transaction helper](../backend/src/db/transaction.ts) · [Migration runner](../backend/src/db/migrate.ts) · [Migration setup and recovery](../README.md#checks-and-migrations)

## 3. Dataset generation and provenance

The assessor supplied six CSVs with **47,830 records**, including **1,000 patient source records**. Importing them yielded **47,190 inserts and 640 rejected observations**. We created the full test workload separately. It had **11,950,030 raw rows**, including **250,000 source patients and 8 million observations**. The benchmark imported **11,790,030** accepted rows and recorded **160,000 rejects**. The demo uses the supplied sample. The measured run used an isolated MySQL instance with the generated files. [Dataset sizes](requirements.md#source-data-and-generator) · [Full-scale run](benchmark.md#measured-results)

1. `createPlan()` chooses the dataset size, calculates anomaly counts from the configured rates, and checks whether the combination is possible.
2. `sample()` mixes the seed, record index, and field number. A child row can compute the ID and attributes it needs from a parent index. For example, an observation obtains its encounter ID and clinical date without keeping every encounter object in memory.
3. `generateDataset()` iterates through each entity's row generator and sends bounded CSV blocks to a file stream. It writes `dataset_manifest.json` after all six files are written, with the seed, counts, anomaly summaries, sizes, and SHA-256 digests. The same seed and settings reproduced identical files.

A **fixture** is the small, predictable dataset used to make a test repeatable. A full-scale profile serves the separate purpose of measuring load. In both profiles, aliases can have trimmed names or demographic conflicts. The generator leaves some contacts blank, gives backfilled observations a later received date, starts some replacement fills before the prior supply ends, and deliberately generates bad observations such as wrong units or duplicate IDs. The demo data, thresholds, and alert evidence are synthetic. [Generator settings](../README.md#generate-synthetic-datasets) · [Planning](../backend/src/data-generator/config.ts) · [Row generation](../backend/src/data-generator/rows.ts) · [File writing](../backend/src/data-generator/generate.ts)

## 4. Streaming imports and worker recovery

**Start here in the code.** Follow `importRouter()` → `localUploadStore().save()` → `submitJob()` → `claimJob()` → `processJob()` → `writeBatch()`. The two major stages are accepting the upload and consuming its saved rows. The job ID connects the stages. [Import router](../backend/src/imports/router.ts) · [Upload storage](../backend/src/imports/storage.ts) · [Job lifecycle](../backend/src/imports/jobs.ts) · [Worker entry point](../backend/src/imports/worker.ts)

| Stage                 | What it does and why it exists                                                                                                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Receive the file      | The import router accepts a raw CSV or JSON-array body before the general JSON parser. The upload store streams to a temporary file, counts bytes, and computes SHA-256 in the same pass. It stores the preserved bytes under the content digest.                                      |
| Create or reuse a job | `submitJob()` records the source file and job in a transaction. A unique key on `(source_identifier, entity, input_format, file_sha256)` makes concurrent identical submissions converge on one job ID. New submissions return `202`. Exact replays return `200` with the existing ID. |
| Claim work            | `claimJob()` locks a ready job or reclaims an expired one, records an attempt, sets a 30-second lease, and issues a new claim token.                                                                                                                                                   |
| Parse and validate    | `readRecords()` yields individual CSV or JSON records, including their ordinal. `validateRecord()` checks the shape, values, dates, codes, and units. The worker accumulates up to 500 checked records per batch.                                                                      |
| Commit one batch      | `writeBatch()` checks the current claim and ordinal, looks up relationships and duplicate IDs in sets, writes accepted rows and individual errors, queues affected refresh keys, and advances progress in one transaction.                                                             |
| Report results        | The browser polls the job status. Count reconciliation is `processed = inserted + skipped + rejected`. A succeeded file can still contain row-level rejects. A framing error can fail a file after earlier batches have already committed.                                             |

**Bounded memory** means memory is tied to stream buffers, the maximum framed record, and a batch of rows. **Backpressure** is how a slow destination limits how fast upstream work proceeds. The upload pipeline waits for the file writer, and the worker waits for the current batch transaction before reading on. Time grows with bytes parsed, rows validated, and database work. Resuming re-reads the saved file from the beginning and skips already committed ordinals, which means recovery can also spend time rereading an already processed prefix. [Record framing](../backend/src/imports/read-records.ts) · [Validation](../backend/src/imports/validate.ts) · [Batch orchestration](../backend/src/imports/process-job.ts) · [Batch persistence](../backend/src/imports/write-batch.ts)

### Walk through a crash

1. Worker A claims job 7 with token A and commits rows 1–500. The checkpoint is now 500.
2. A loses its connection during the next batch. MySQL rolls back an uncommitted transaction. The checkpoint still points to the last committed row.
3. A's lease expires. Worker B claims the job with token B and records the previous attempt as interrupted. B reopens the file, skips committed rows, and continues.
4. If A comes back, `lockClaim()` requires its token to match the current unexpired claim before it can write progress or data. A's old token fails that check.

A **lease** answers when work can be reclaimed. A **claim token** answers which attempt owns the current write. **Idempotency** means repeating the same operation has the same logical effect. The file's unique job key, stable source IDs, and the transaction around each checkpoint work together to give retries that property. An identical existing source record can count as a skip. A conflicting record is rejected. A duplicate observation ID within the same import gets its own validation error. The integration test exercises two concurrent submissions of one 50,000-record file, a killed worker, and exactly 50,000 stored rows at completion. [Batch and retry code](../backend/src/imports/write-batch.ts) · [Concurrent import test](../backend/tests/integration/imports.test.ts)

## 5. Patient matching and Levenshtein distance

There are three separate steps in the match workflow. **Blocking** decides which pairs are worth comparing. **Scoring** explains the evidence for those pairs. **Review** is where an authorized person can link identities. You can show these as three different decisions during the presentation.

1. A reviewer requests a scan. `enqueueMatchRun()` saves the maximum source patient ID as a scan boundary. The queue permits one active run. `scanMatches()` pages through the source IDs and saves its position so it can resume.
2. `partners()` retrieves records from a different facility that meet either indexed block. They share **normalized surname and birth year**, or **the same nonblank contact token**. `UNION DISTINCT` combines the two result sets so a pair admitted by both blocks is compared once. The source-ID ordering also keeps `(A, B)` and `(B, A)` from becoming two separate comparisons.
3. `ownerScorer(left, right)` receives two `MatchRecord` objects. `left.firstName` and `right.firstName` are their first-name fields. It normalizes each part and scores first and last names independently. `assess()` adds birth-date and contact points and saves the evidence needed for review.
4. `reviewCandidate()` checks the reviewer and locks the candidate. On confirmation, `mergePatients()` locks both active identities, keeps the lower HealthIQ ID, attaches the source records to it, and updates earlier aliases in the same transaction. The review records the actor and reason and queues a patient-alert refresh. A rejection records a decision and leaves the links as they are.

[Match worker and blocking](../backend/src/matches/scan.ts) · [Blocking indexes](../backend/migrations/0021_source_patient_blocking.sql) · [Name scorer](../backend/src/matches/owner-scorer.ts) · [Review transaction](../backend/src/matches/review.ts)

### Work the 2D matrix by hand

`editDistance(left, right)` builds a matrix. Cell `dp[i][j]` is the fewest edits needed to turn the first `i` characters of the left string into the first `j` characters of the right string. Going from or to an empty prefix requires one edit per character, so the top row and left column count up from zero.

Each interior cell takes the cheapest of three options. Delete a character by taking the cell above plus one. Insert a character by taking the cell to the left plus one. Use the diagonal and add zero if the current characters agree or one if they differ. This is **dynamic programming** because every cell reuses answers for smaller prefixes.

```ts
const cost = left[i - 1] === right[j - 1] ? 0 : 1;
dp[i][j] = Math.min(
  dp[i - 1][j] + 1, // Deletion
  dp[i][j - 1] + 1, // Insertion
  dp[i - 1][j - 1] + cost, // Substitution
);
```

| `john` → `jon` | `∅` | `j` | `jo` | `jon` |
| -------------- | --: | --: | ---: | ----: |
| `∅`            |   0 |   1 |    2 |     3 |
| `j`            |   1 |   0 |    1 |     2 |
| `jo`           |   2 |   1 |    0 |     1 |
| `joh`          |   3 |   2 |    1 |     1 |
| `john`         |   4 |   3 |    2 | **1** |

The result is one deletion. `scoreNamePart()` divides the distance by the longer name length so the score reflects string length. An exact nonempty name part gets 20 points, and a missing part contributes zero. For `John` and `Jon`, the first-name calculation is `20 × (1 − 1/4) = 15`. `Adebayo` matches exactly for 20. Same date of birth adds 40, and the shared contact adds 20. The supplied pair scores **95**. A known date-of-birth conflict subtracts 40. The standard review threshold is 60, with a separate flagged review case for an exact full name and matching contact alongside conflicting birth dates. [Name scorer](../backend/src/matches/owner-scorer.ts) · [Recorded match outcomes](implementation-plan.md#m4-match-scorer-verification)

The matrix uses **O(mn) time and space** for names of lengths `m` and `n`. Blocking reduces the number of times we build a matrix. The sample compared **316 pairs** out of **483,307** possible cross-facility pairs. Dense blocks can still get expensive. A surname typo with no shared contact can keep a true match outside both blocks. Common names with matching birth dates can surface false positives. **Precision** asks how many flagged pairs are true matches. **Recall** asks how many true matches we found. The sample's canonical identities are undisclosed, so the count of candidates is evidence of workload. The labeled synthetic cases demonstrate specific limits. [Matching verification and trade-offs](implementation-plan.md#m4-match-scorer-verification)

## 6. Patient search and timeline

`searchPatients()` starts with active HealthIQ IDs. It uses `EXISTS` to ask if any linked source matches the name or facility filter and resolves earlier IDs to the current identity. The display name and date of birth come from the first linked source record in source-ID order. A profile can therefore display one source's demographics and draw clinical history from several sources. [Patient search and timeline queries](../backend/src/patients/queries.ts) · [Patient search decision](decisions/0013-patient-search.md)

`patientTimeline()` uses **common table expressions**, the named query fragments after `WITH`. `target` resolves the requested ID. `linked` finds its facility records. `events` uses `UNION ALL` to stack encounter, observation, dispense, and appointment rows in a shared response shape. `page` applies the sort and limit. The sort key is `(eventDate, eventType, eventId)` newest first, with type and ID providing a stable order on the same day. An appointment event uses its scheduled date, so an upcoming appointment may appear at the top.

A page cursor records the last returned sort key and the resolved patient ID. To fetch the next page, the server selects keys smaller than that last key, then requests one extra record to see if another page exists. If identity review changes the resolved patient between requests, the API can return `409 TIMELINE_CHANGED` and ask for a fresh first page. The React overview keeps the first page's 20 newest events available while you browse older pages. The summary labels the scope when more events exist. [Timeline route](../backend/src/patients/router.ts) · [Patient view](../frontend/src/Patients.tsx)

For a simpler SQL exercise, read a page of active IDs after ID `20`. Replace `20` with the final ID from the previous page. This is the idea behind **keyset pagination**.

```sql
SELECT patient_id
FROM patients
WHERE merged_into_patient_id IS NULL AND patient_id > 20
ORDER BY patient_id
LIMIT 5;
```

## 7. Medication coverage and interval merging

`patientMedicationCoverage()` resolves the HealthIQ ID and uses SQL to fetch potentially overlapping fills for the requested medication across linked facilities. `countCoveredDays()` calculates the number of **distinct calendar days** supplied inside the reporting window. It converts dates to UTC day numbers so local timezone shifts have no effect on the counts. A fill for `N` days ends on `dispenseDate + N − 1`, so a one-day fill covers its dispense date. [Coverage query](../backend/src/coverage/queries.ts) · [Interval algorithm](../backend/src/coverage/count-days-covered.ts)

The algorithm clips each interval to the report's start and end, drops intervals that miss the window, and sorts the remainder by start day. While scanning, it keeps one current interval. If `next.start <= currentEnd + 1`, the next interval overlaps or touches it and the end becomes the later end. On a gap, it adds `currentEnd - currentStart + 1` to the total and starts a new interval. Then it adds the final interval. Contained and repeated fills extend the union only if they actually add a day.

```ts
if (next.start <= currentEnd + 1) {
  currentEnd = Math.max(currentEnd, next.end);
} else {
  totalDays += currentEnd - currentStart + 1;
  currentStart = next.start;
  currentEnd = next.end;
}
```

| Worked case                             | Calculation                                              |
| --------------------------------------- | -------------------------------------------------------- |
| Fill A                                  | January 1–30 is 30 days.                                 |
| Fill B                                  | January 20–February 10 is 22 days.                       |
| Shared days                             | January 20–30 is 11 days.                                |
| Combined coverage                       | January 1–February 10 is **41 unique days**.             |
| Report clipped to January 25–February 5 | Seven January days plus five February days gives **12**. |

For `n` fills, clipping and scanning are linear. Sorting dominates at **O(n log n) time**, and the interval array uses **O(n) space**. An edge case worth showing is a one-day reporting window, where `end - start + 1` must return one when covered. [Interval tests](../backend/tests/unit/count-days-covered.test.ts) · [API and boundary tests](../backend/tests/integration/cohorts.test.ts)

## 8. Cohort expressions and generated SQL

A **cohort** is a group of patients selected by criteria. In HealthIQ, the React builder keeps an editable tree. A group contains child nodes and an `AND` or `OR` operator. A leaf is one rule such as an age comparison, the latest lab value, or a missed appointment. `toExpression()` converts the draft into a JSON expression. The API's `readCohortExpression()` validates the actual request, including date windows, test codes, operators, and limits of eight levels and 64 nodes. A compiled **predicate** is a condition that MySQL evaluates in `WHERE`. [Cohort builder](../frontend/src/Cohorts.tsx) · [Request validator](../backend/src/cohorts/validate-expression.ts)

Read the following expression as **age is at least 18 and either the latest January HBA1C is at least 8 or the patient has a missed appointment**. The example is a synthetic filter.

```json
{
  "kind": "group",
  "operator": "AND",
  "rules": [
    { "kind": "age", "operator": ">=", "value": 18 },
    {
      "kind": "group",
      "operator": "OR",
      "rules": [
        {
          "kind": "latestLab",
          "testCode": "HBA1C",
          "operator": ">=",
          "value": 8,
          "window": { "start": "2025-01-01", "end": "2025-01-31" }
        },
        { "kind": "missedAppointment" }
      ]
    }
  ]
}
```

`compileCohortExpression()` calls itself for each child of a group. Each child returns `{ sql, parameters }`. The group wraps the joined SQL in parentheses and flattens the values in child order. That preserves `A AND (B OR C)` and makes the first `?` correspond to the first parameter. Age and demographics use the display record. Labs, missed appointments, and visit absence search all source records linked to the patient. `EXISTS` asks whether at least one row matches. `NOT EXISTS` asks whether zero match. A patient with zero encounters can therefore meet a no-visit rule. [Compiler](../backend/src/cohorts/compile-expression.ts) · [Cohort compiler notes](implementation-plan.md#cohort-compiler-walkthrough)

```ts
const children = expression.rules.map(compileCohortExpression);
return {
  sql: `(${children.map(({ sql }) => sql).join(` ${expression.operator} `)})`,
  parameters: children.flatMap(({ parameters }) => parameters),
};
```

### Select the latest result first

This read-only practice query reflects the selection inside a `latestLab` leaf. Here the active patient ID and dates are literal values so you can read the query directly. The application binds them as parameters and refers back to the current patient from its outer query.

```sql
SELECT o.observation_id, o.observed_at, o.value_numeric
FROM source_patients AS s
JOIN encounters AS e ON e.patient_source_id = s.patient_source_id
JOIN observations AS o ON o.encounter_id = e.encounter_id
WHERE s.patient_id = 4
  AND o.test_code = 'HBA1C'
  AND o.observed_at BETWEEN '2025-01-01' AND '2025-01-31'
ORDER BY o.observed_at DESC, o.observation_id DESC
LIMIT 1;
```

The sample query returned `O00028985`, measured January 29, 2025, with a value of `9.2`. `BETWEEN` includes both endpoints. Sorting descending and taking one row gives the latest accepted observation inside that window. The second sort key picks the greater observation ID on the same day. The compiled comparison happens **after** this selection. For example, if an earlier result is `9` and the latest is `7`, a rule requiring latest `>= 8` gives false. The compiler uses `COALESCE(..., FALSE)` so a missing observation also gives false. A no-visit rule includes the date exactly 120 days before the reference date in its lookback, so a visit on that boundary prevents the patient from qualifying. [Latest lab decision](decisions/0020-cohort-latest-lab-semantics.md) · [Clinical-date and boundary tests](../backend/tests/integration/cohorts.test.ts)

`executeCohort()` saves a definition or looks up one that belongs to the signed-in account. Inside a transaction it creates a run and uses `INSERT ... SELECT` to copy matching patients and their display values into `cohort_results`. The affected-row count becomes the run's result count. The `(run_id, patient_id)` key supports both paginated reads and the streamed CSV. A later import or match leaves that run's rows intact. Rerunning the definition makes a new snapshot from current data. Compiler work depends on the size and nesting of the tree. SQL runtime depends on how many patients are considered and how much data each rule reads per patient. [Run and result queries](../backend/src/cohorts/queries.ts) · [Result routes and CSV](../backend/src/cohorts/router.ts) · [Snapshot decision](decisions/0021-cohort-result-snapshots.md)

## 9. Monitoring, the refresh queue, and the dashboard

A **monitoring rule** identifies repeated test values within a defined time window. `evaluateMonitoringRule()` does the calculation for one patient. It filters to the chosen test and threshold, sorts qualifying observations by clinical day and observation ID, and slides two pointers over the sorted list. The right pointer includes the whole current day. The left pointer advances past items older than `trigger day − window days + 1`. The difference between the pointers is the count in that inclusive window. If the count reaches the minimum, the evaluator emits a window with the most recent supporting observations needed to meet the rule.

For example, take a five-day simulation rule that needs two qualifying results. A result on Jan 1 and another on Jan 5 produce one trigger on Jan 5, since both dates are in Jan 1–5. Adding a result on Jan 11 produces no Jan 11 trigger because its window is Jan 7–11 and contains only one result. If a result measured on Jan 10 arrives late, Jan 11 now has two qualifying results and can trigger on refresh. Several qualifying results on one day contribute to its count and produce one trigger for that day.

For `n` supplied observations and `q` qualifying observations, filtering costs O(n), sorting costs O(q log q), and the two pointers scan the sorted data in O(q). Emitting evidence also copies up to `minimumMatches` items for each triggered window. The alert's database key is `(rule_id, patient_id, trigger_date)`, so refreshing the same derived alert is an upsert. **Upsert** means insert on first occurrence, update on key conflict. Acknowledged alerts keep their recorded evidence on subsequent refreshes. [Sliding-window code](../backend/src/monitoring/evaluate-rule.ts) · [Alert persistence and acknowledgement](../backend/src/monitoring/queries.ts) · [Monitoring tests](../backend/tests/unit/evaluate-monitoring-rule.test.ts)

### How derived data stays current

**Derived data** is information calculated from the original clinical records. An entry in `refresh_queue` identifies something to recalculate. For example, an accepted observation queues its original facility and clinical date for dashboard totals and its active patient ID for alerts. Several observations affecting the same target share a pending key. A new rule queues work to find eligible patient keys from existing observations. An identity link queues the surviving and absorbed patient IDs.

`processRefresh()` locks one ready key with `FOR UPDATE SKIP LOCKED` and takes a savepoint. It recalculates the affected data and deletes the queue key in the same transaction. If the process disconnects before commit, the key remains available after rollback. A handled failure can roll back the recalculation to the savepoint and record a delayed retry. Import jobs use leases and checkpoints because they span transactions. Refresh jobs hold a lock for one recalculation transaction. [Queue writers](../backend/src/refresh/queue.ts) · [Refresh transaction](../backend/src/refresh/process.ts) · [Refresh design](decisions/0022-monitoring-refresh-queue.md)

`refreshFacilityDay()` counts encounters, observations, appointments, and missed appointments for one facility and date, then **replaces that day's totals** in `analytics_daily`. Reprocessing an affected date gets the current count without adding a second copy. `facilityAnalytics()` uses `GROUP BY` for the per-facility totals. `analyticsTrends()` groups by day for the time series. Reporting days count days with observations in the selected window. The dashboard exposes pending and failed refresh work, because results reflect the last completed refresh. [Analytics queries](../backend/src/analytics/queries.ts) · [Overview screen](../frontend/src/Overview.tsx) · [Full recalculation test](../backend/tests/integration/refresh.test.ts)

## 10. Authentication and the React request lifecycle

| Flow                          | Main code and behavior                                                                                                                                                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First account and invitations | `bootstrapAdmin()` sets up an administrator on an empty account table. Account admins issue expiring links, and an invited user sets a password and starts as a viewer. Reviewer and import permissions are granted separately.                                                                                                 |
| Sign-in and password storage  | Passwords are verified against salted `scrypt` hashes. Sign-in issues a signed access token and an HttpOnly cookie for refresh. The access token lasts up to 45 minutes, and the session has a three-day sign-in window.                                                                                                        |
| Session restoration           | React `restoreSession()` uses the refresh endpoint on startup. The server rotates the refresh token, and the browser keeps the current access token in memory. `authenticatedResponse()` can try one refresh after a `401` and retry for the same account.                                                                      |
| Permission checks             | `requireRole()` verifies the token and route role. Writes such as candidate review, role changes, named-account imports, and alert acknowledgement also check the current session and permission in MySQL. Ordinary signed reads use token claims, so a previously issued token can authorize those reads until it expires.     |
| Logs and audit                | `createApp()` adds a request ID, logs method/status/duration, and formats API errors. `audit()` stores durable records of actions such as review decisions and permission changes. The two mechanisms answer different questions. The request log helps trace an HTTP call. An audit row identifies who took a recorded action. |

[Auth router](../backend/src/auth/router.ts) · [Accounts and session persistence](../backend/src/auth/accounts.ts) · [Credential functions](../backend/src/auth/credentials.ts) · [Authorization middleware](../backend/src/auth/access.ts) · [Frontend session and API client](../frontend/src/api.ts)

`App.tsx` uses React Router to select a screen. The signed-in workspace owns a TanStack Query client. `useQuery()` handles reads and caching, and `useMutation()` handles user actions such as submitting a file or confirming a match. Many screens keep a form draft separate from the applied filter so typing doesn't fire a request on every keystroke. `usePager()` stores cursor history. `QueryFeedback` handles loading, empty, error, and retry states. Vite proxies `/api` to the local Express server, so browser requests can use a consistent origin. [App and routes](../frontend/src/App.tsx) · [Pagination state](../frontend/src/paging.ts) · [Shared UI states](../frontend/src/ui.tsx) · [Vite proxy](../frontend/vite.config.ts)

| Screen           | Start reading here                                                              | API trail                                                                |
| ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Overview         | `Overview()` in `Overview.tsx`                                                  | `/api/analytics/facilities`, `/api/analytics/trends`, and refresh status |
| Patients         | `Patients()`, `Timeline()`, `PatientOverview()`, `Coverage()` in `Patients.tsx` | Search, timeline, and coverage under `/api/patients`                     |
| Cohorts          | `GroupEditor()`, `toExpression()`, `CohortResults()` in `Cohorts.tsx`           | `/api/cohorts/execute`, results pages, and CSV export                    |
| Match review     | `Matches()`, `Review()` in `Matches.tsx`                                        | Candidate list, match run polling, and review decision                   |
| Imports and jobs | `Imports()` and `JobDetails()` in `Imports.tsx`                                 | Upload, job polling, and rejected-row pages                              |
| Alerts           | `Alerts()` and `MonitoringForm()` in `Alerts.tsx`                               | Create monitoring rules, search alerts, acknowledge evidence             |
| Account access   | `Accounts()` in `Accounts.tsx`                                                  | Issue invitations and update account permissions                         |

## 11. Evidence, query plans, and known limits

### How to talk about the measurements

The full import processed 11,950,030 raw rows in **1,728.31 seconds** at **6,914 rows/sec**, with **128.3 MiB** peak import-worker RSS. RSS is the process's resident memory, an estimate of how much of its memory was in RAM. That number measures the import worker. The API and MySQL had their own recorded memory peaks. For the HTTP measurements, p50 is the median observed latency and p95 is the value at the 95th percentile. The run measured p95 of **89.72 ms for facility-filtered patient search**, **11.63 ms for a patient's timeline**, and **9.49 ms for reading a saved cohort page**. Creating a new full-scale cohort was a separate measurement and took **31.4 seconds**. [Benchmark method and scope](benchmark.md) · [Benchmark scripts](../backend/scripts/benchmark-import.mjs) · [Read workload script](../backend/scripts/benchmark-queries.mjs)

`EXPLAIN` describes the execution plan. `EXPLAIN ANALYZE` runs the query and reports actual rows, timings, and loop counts. Read the tree as a set of operations. An index lookup navigates directly to matching key values. A scan reads a broader set. A sort orders intermediate rows. A node that looks cheap can still dominate if it runs many times.

The easiest plan to explain is the **timeline observation lookup**. In the benchmark, MySQL started from one patient's source record, used the patient-source index to find eight encounters, and used `ix_observations_encounter_date` to find 32 observations. Measured execution time was **2.67 ms**. In a controlled comparison with that observation index ignored, MySQL scanned all **7.84 million accepted observations** and took **5,975 ms**, returning the same 32 rows. This measures the observation query shape. The timeline's HTTP p95 comes from the separate API workload. [Measured plans](benchmark.md#query-plans) · [Raw plans](benchmark-plans.txt)

For the intentionally slow query discussion, use the **latest-lab cohort**. The plan executes a dependent lookup for each of **250,000 active patients** and probes about **2 million encounters** across the run. It has to find the latest eligible observation across a patient's linked encounters. Adding `(encounter_id, test_code, observed_at, observation_id)` in the benchmark schema let MySQL narrow those probes by test code as well as encounter. The query's measured plan time dropped from **26.829 s to 23.192 s**, with the same **12,443** matching patients. The candidate index was a benchmark experiment. Baseline migrations retain the original indexes. Another design to discuss is maintaining a patient-level lab projection for frequently queried windows. It would add storage and require refresh logic for late observations and identity links. The implementation uses the current relational query. [Cohort plan comparison](benchmark.md#query-plans) · [Baseline observation index](../backend/migrations/0007_observations.sql)

### What the tests prove

| Evidence                                                           | What to open                                                                                                                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Matching and coverage                                              | [Name scorer unit tests](../backend/tests/unit/owner-scorer.test.ts) · [Patient and match integration tests](../backend/tests/integration/patients.test.ts) · [Interval unit tests](../backend/tests/unit/count-days-covered.test.ts) |
| Latest lab, same-day tie, date conventions, and snapshot stability | [Cohort integration tests](../backend/tests/integration/cohorts.test.ts)                                                                                                                                                              |
| File replay, row rejects, and interrupted-worker recovery          | [Import integration test](../backend/tests/integration/imports.test.ts) · [Parser unit tests](../backend/tests/unit/import-parsers.test.ts)                                                                                           |
| Incremental totals and alert acknowledgement                       | [Refresh integration test](../backend/tests/integration/refresh.test.ts) · [Sliding-window unit tests](../backend/tests/unit/evaluate-monitoring-rule.test.ts)                                                                        |
| Reproducible fixtures and schema integrity                         | [Generator unit tests](../backend/tests/unit/data-generator.test.ts) · [MySQL integration tests](../backend/tests/integration/mysql.test.ts)                                                                                          |

The submission setup run recorded **17 passing unit tests and 11 passing MySQL checks and subtests**. Both production builds passed. Fresh-schema verification applied all 29 migrations and ran the supplied sample through import and refresh. A clean dependency install remains unverified in this environment because npm registry access failed during the check. [Setup verification](implementation-plan.md#submission-setup-verification) · [Public acceptance cases](../tests/public_acceptance_cases.json)

### Limits to describe accurately

- **Cohort execution is synchronous.** Paging and exporting use the fast saved result. A new full-scale query can take tens of seconds.
- **The full benchmark measured import and selected read workloads.** The full-scale run ended with 281,080 refresh keys queued. Refresh correctness and completion were verified on the sample and deterministic fixture. Full-scale refresh duration remains unmeasured.
- **The upload store is local.** With a single machine, the API and import worker share the upload directory. Separate hosts would need durable shared storage.
- **The patient overview summarizes recent events.** It has the data the supplied files contain. Additional structured fields such as allergies and diagnoses would require new source inputs.

[Benchmark boundary](benchmark.md#remaining-background-work) · [README limitations](../README.md#known-limitations-and-future-improvements)

## 12. Presentation and technical walkthrough

### One way to run the demo

1. Use the supplied sample in `healthiq_dev`. Start the API and React frontend, plus whichever workers the demo needs. Sign in and verify that your named account has reviewer and import administrator permissions for the relevant screens. The live demo can run locally. [Local setup and workers](../README.md#load-a-local-demo)
2. **Start with one clinical record.** Search for a patient, open the timeline, and expand the source details on an observation. Explain the facility, encounter, and file links.
3. **Show import progress and traceability.** Open a completed job, show its accepted and rejected counts, and open one specific reject. For a rerun of the exact same supplied file, use the original source identifier to demonstrate reuse of the job. A new synthetic upload can demonstrate the queue going from submission to completion.
4. **Show match evidence before choosing a decision.** Use John and Jon Adebayo if the pair is pending, or the documented sample decision and score. Explain what a confirmation changes and how original lab and encounter records remain traceable.
5. **Run a cohort and export it.** The sample verification used `age >= 18 AND latest January 2025 HBA1C >= 8` and found 67 patients with the recorded sample state. Explain latest-result selection and compare the CSV with the saved count.
6. **Show a dashboard or alert, then the benchmark.** Indicate the refresh state and the distinction between the local sample and the isolated full-scale run. Use the observation lookup plan to explain measured index impact.

### Questions to practice answering

| Likely question                                                         | Points to explain in your own words                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How do two workers avoid double processing?                             | MySQL locks the job during the claim. The lease enables takeover and the token fences off the previous attempt. Committing writes and checkpoint together keeps retry progress truthful.                                                                                  |
| Why use blocking and edit distance together?                            | Blocking narrows the search. The matrix scores the candidate's name evidence. Other signals and human review are needed because names can coincide or differ across facilities.                                                                                           |
| Why are 30 and 22 days equal to 41 covered days here?                   | Eleven dates overlap. Sort, clip, and merge ranges, then count inclusive calendar days. An exact window boundary is covered when it falls inside a surviving interval.                                                                                                    |
| How would you add a cohort rule?                                        | Describe the new leaf's semantics and date behavior first. Add a node variant, a runtime validator, and a compiler branch with bound values. Exercise it inside a nested group and test an empty or boundary case. The React editor also needs to collect the rule input. |
| Why does the cohort use the latest value before applying the threshold? | The question is about the patient's latest eligible measurement. Filtering by threshold before sorting would risk selecting an older qualifying result. Clinical date comes first and observation ID breaks ties.                                                         |
| Why should we believe an index improved this query?                     | Compare actual rows, loops, and timings from `EXPLAIN ANALYZE` under the same workload. Confirm that the result count is unchanged, then explain which scan or lookup changed.                                                                                            |
| Why use MySQL itself as the queue?                                      | Job state and data writes can share the same database transactions. The design uses the stack required by the assessment and avoids operating a separate broker. Database polling and additional write load are trade-offs to measure.                                    |
| Why can the timeline update before the dashboard?                       | The timeline reads accepted clinical events. The dashboard uses derived totals, which refresh from queued keys after import commits.                                                                                                                                      |

Before the presentation, rehearse the 2D name matrix, the 41-day coverage case, the latest-lab query, and the before-and-after timeline index plan. These map directly to the four areas the assessment calls out in the final review. [Walkthrough requirement](requirements.md#evidence-and-submission)
