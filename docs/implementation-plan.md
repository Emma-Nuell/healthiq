# HealthIQ implementation plan

Use the [requirements checklist](requirements.md) to keep coverage visible and the [architecture overview](architecture/overview.md) to review pending decisions. The assessment's three-week outline is a sequencing guide. Treat a milestone as complete after its verification runs and the results are recorded. Use collaborative mode for substantial work.

| Milestone | Depends on | Deliverable and acceptance gate | Verification |
| --- | --- | --- | --- |
| **M0 · Assessment setup** | Official documents and package | Root engineering instructions, traceable requirements, architecture proposals, local audit, and incremental plan. Both existing apps can be started independently. | Validate supplied checksums and fixture counts, build/lint the frontend, smoke-test the app entry points, and record missing automated tests and pending decisions. |
| **M1 · Reproducible local foundation** | M0, D1–D3 approval | Agree Node/TypeScript tooling and native MySQL versus Compose. Add validated env handling, a minimal testable Express entry point, pooled MySQL, an explicit migration command and ledger, and independent run instructions. Use an isolated development and integration database. | Run type checks, lint, and service smoke checks. Verify actual MySQL version, an initial migration on an empty test schema, repeat apply, and a database-unavailable readiness response. Add a runnable test command and one failure-path test. Trace to `SYS-01`, `API-02`, `SUB-01`. |
| **M2 · Clinical schema and generator** | M1, D4 approval | Migrate source identities, clinical relationships, uniqueness, and provenance. Deliver a small deterministic test fixture and a seeded Node CLI with configurable scale and anomalies. | Verify FK and uniqueness failures, the source dictionary, date conventions, seed reproducibility, and exact generator targets. Test count and anomaly reporting. Trace to `DATA-01`–`DATA-06`, `BE-07`. |
| **M3 · Streaming imports and durable jobs** | M2, D5 approval and import authorization from D6 | Receive CSV/JSON streams, keep durable file provenance, write bounded batches and rejected rows, reconcile counts, and expose import/job status including progress and retries. Enable concurrent worker claims and recovery. | Seed all six supplied files. Verify 31,360 accepted and 640 rejected observations. Automate both public reject cases, a malformed-input path, a twice-submitted 50,000-row input, a crash during processing, and a retry after a committed batch. Record worker and job outcomes and intentional duplicates. Trace to `BE-01`, `BE-06`, `CASE-04`, `CASE-05`, `EVID-03`. |
| **M4 · Patient APIs and match review** | M3, D4/D6 identity and API contracts, D7 match design | Serve patients and cross-facility timelines. The owner develops edit distance and review scoring. Expose candidates, rationale, and authorized review decisions with auditable identity links. | Run `DUP-001/002`, conflict and missing-field fixtures, timeline ordering and pagination, and role and audit tests. Measure candidates per block rather than assuming a complexity result, and explain score precision/recall. Trace to `BE-02`, `CASE-02`, `UI-02`, `UI-04`. |
| **M5 · Cohorts and medication coverage** | M3; M4 for reviewed identity semantics; D6/D7 | The owner develops cohort expressions/SQL compilation and interval merging. Persist cohort definitions, execute queries, paginate results and counts, and support CSV export. Calculate unique covered days per medication. | Run `MED-001` and `LAB-001/002`. Exercise nested logic, invalid expression inputs, boundary-date cases, missing events, rejected observations, repeat fills and gaps. Check that API pages, counts, and exports agree under the chosen consistency contract. Capture the first real cohort plans. Trace to `BE-03`, `BE-04`, `CASE-01`, `CASE-03`, `UI-03`, `EVID-02`. |
| **M6 · Monitoring and analytics** | M3–M5 as dictated by metric inputs, D7 | Deliver configurable rolling metrics, explained/deduplicated alerts, acknowledgement, and incremental facility/daily analytics. Expose analytics and alert APIs. | Exercise repeat ingestion, late observations, delayed retry, acknowledgement and traceable alert triggers. Compare incremental and full results with deterministic fixtures. Trace to `BE-05`, `BE-06`, `EVID-03`, `UI-01`, `UI-06`. |
| **M7 · React integration** | API contracts from M1 and M3–M6 | Implement the six screens in vertical slices against available endpoints. Demonstrate server-side filters and pagination, cohort export, match review, monitoring feedback, and alert acknowledgement. | Exercise loading, empty, error, and success states. Verify representative paths and authorization using real local backend responses. Check all 12 minimum API routes and the supporting operations used by the UI. Trace to `API-01`, `API-02`, `UI-01`–`UI-07`. |
| **M8 · Full-scale evidence and handoff** | M2–M7 | Run the complete synthetic workload. Capture import memory, throughput, and duration, API p50/p95, exact counts, environment and MySQL version, bottlenecks, and multiple-worker/recovery evidence. Finalize submission docs and demonstration. | Run `EXPLAIN ANALYZE` for at least three important queries, including a cohort query. Compare the effect of indexes using actual plans. Reproduce setups and runs with documented commands. Deliver a short recording or live demo and rehearse the walkthrough. Trace to `EVID-01`–`EVID-03`, `SUB-01`–`SUB-03`. |

## M1 verification

D1–D3 were approved and recorded in [the decision records](decisions/README.md). MySQL reported version 8.4.13. The development and integration accounts each connected to their own schema and were denied access to the other.

- Ran `npm run typecheck`, `npm run lint`, and `npm run build` for both packages. All passed.
- Ran backend `npm test` and `npm run test:integration`. Three routine tests and one MySQL integration test passed.
- Ran `npm run migrate -- status` and `npm run migrate` on both empty databases. Migration 0001 applied once in each database. A repeat run reported no pending migrations, and the test ledger had the expected checksum. A runner waited for a deliberately held MySQL migration lock and finished without reapplying the migration.
- Verified HTTP 200 on `/api/health` with MySQL available and unavailable. `/api/ready` returned HTTP 200 when its MySQL query succeeded and HTTP 503 with the database port pointed at a closed port.
- Used the local npm cache to resolve and install packages because registry access was blocked. An offline `npm ci --dry-run` passed for both lockfiles.

## M2 clinical schema verification

- Applied migrations 0002–0009 on `healthiq_test` and `healthiq_dev` using `npm run migrate`. A repeat run on each reported that all migrations were already applied.
- Backend `npm run typecheck`, `npm run lint`, and `npm run build` passed. Backend `npm test` passed all three routine tests. `npm run test:integration` passed all five checks on the isolated test database.
- Inserted 47,190 valid supplied rows into the migrated test schema in a rollback-only check. This included 31,360 observations. The check excluded the 640 invalid observations before insertion. All fixture rows were rolled back.

## M2 generator verification

- `npm run generate:data -- --profile fixture --seed 42` wrote 1,103 rows. The tests regenerated this fixture twice and verified its file contents, hashes, relationships, and anomaly counts.
- `npm run generate:data -- --profile full --seed 42` wrote 11,950,030 rows across six files on Windows with Node 22.23.2. A second run with the same settings and a different output name produced a byte-identical manifest and CSVs. The first run took 95.77 seconds with 101.7 MiB peak process RSS. The repeated run took 158.86 seconds with 101.1 MiB peak RSS. These are file-generation measurements.
- An independent scan reconciled all six row counts and checksums, including 7,840,000 accepted observations, 160,000 invalid observations, and 800,000 late observations. It also checked aliases, demographic conflicts, blank contacts, and overlapping supplies against the generated records. The supplied CSVs still match their original checksums.
- Backend typecheck, lint, build, and five routine tests passed. MySQL checks timed out during concurrent full generation and all five passed on a separate repeat run.

## M3 import verification

- Applied migrations 0010–0013 on `healthiq_test` and `healthiq_dev`. The streaming API and separate worker completed `npm run import:sample` in the development database. Job IDs 1–6 processed 47,830 rows, inserted 47,190, and recorded 640 observation rejections. Observations accounted for 31,360 of the inserted rows. A second submission reused all six jobs and their existing attempts.
- Database checks reconciled counts in every source table, verified 1,000 active HealthIQ patient IDs, and matched the original SHA-256 digests to the job metadata and saved upload files.
- Backend `npm run typecheck`, `npm run lint`, and `npm run build` passed. `npm test` passed eight tests, and `npm run test:integration` passed six tests and subtests.
- The import integration test sent a 50,000-row file twice simultaneously and received one logical job. It killed a worker after a batch committed, advanced the abandoned lease to its expiry in the test database, and let a replacement finish. The old claim was fenced and the database held exactly 50,000 rows. The same test exercised the public validation errors, a malformed JSON file, and a retryable storage failure.

## M4 patient APIs and review infrastructure verification

- Applied migrations 0014–0021 to `healthiq_test` and `healthiq_dev`. Development still has 1,000 issued and active patient IDs. First-administrator setup awaits the owner's chosen credentials.
- Backend `npm run typecheck`, `npm run lint`, and `npm run build` passed. `npm test` passed eight unit tests, and `npm run test:integration` passed seven tests and subtests. The compiled API reported HTTP 200 for health and readiness and HTTP 401 for unauthenticated patient and match-list requests.
- The MySQL integration suite exercises invite redemption, token expiry and renewal, reviewer revocation, cross-facility candidate selection, duplicate blocks, birth-date conflicts, scan resumption after an expired claim, pending rescoring, frozen review history, and confirmation of two linked pairs. Search and paginated timeline results resolve earlier IDs and preserve clinical dates and facilities.
- A read-only check on the supplied dataset found `SP000951` once from `SP000001` despite two matching blocks. `SP000002` did not pass blocking for that anchor. `EXPLAIN ANALYZE` showed an index range scan on `ix_patient_surname_year` and `ix_patient_contact` respectively, with one output row from each block for this lookup.
- See [local setup and endpoint contracts](../README.md#patient-and-match-review-apis), the [trial scoring decision](decisions/0017-match-scoring-signals.md), and the [approved scan and rerun policy](decisions/0018-reviewer-triggered-match-scans.md).

## M4 match scorer verification

- Loaded the supplied facility and source-patient CSVs into the isolated local MySQL 8.4.13 test schema. Submitted the scan through the authenticated reviewer API, ran the match worker with `--once`, and read the review queue through the API. The worker compared 316 pairs out of 483,307 possible cross-facility pairs across 1,000 source records and 30 facilities. Surname and birth year admitted 304 pairs, contact admitted 38, and 26 qualified under both rules. The queue had 36 candidates, including four flagged birth-date conflicts.
- **DUP-001** appeared once as a standard review candidate. John and Jon Adebayo earned 15 first-name points, 20 surname points, 40 birth-date points, and 20 contact points, for a total of 95. **DUP-002** qualified under neither block and produced no candidate. All 1,000 issued patient identities remained distinct after the scan.
- The [automated MySQL test](../backend/tests/integration/patients.test.ts) rescored a pending queue using the real scorer. The pair with similar names, matching birth dates, and missing contact scored 70 and entered standard review. The pair with an exact full name and shared contact but conflicting birth dates scored 20 and entered flagged review below standard candidates.
- Backend typecheck and lint passed. Backend unit tests passed all 11 checks, and the isolated MySQL integration suite passed all seven checks and subtests.

The supplied data leaves canonical identities undisclosed, so the queue count measures review workload. A second worker run added the following labeled synthetic pairs to check how the trial threshold and blocking rules behave.

| Known relationship | Evidence | Observed outcome |
| --- | --- | --- |
| Two distinct people | Identical names and birth dates, both contacts missing | Standard candidate at 80 |
| Two records for one person | Matching first name and birth date, a one-edit surname typo, both contacts missing | Neither block admitted the pair |
| Two records for one person | Identical names and shared contact, one birth date missing | Standard candidate at the inclusive cutoff of 60 |

The cutoff of 60 lets a strong pair with a missing birth date reach review. A cutoff above 60 would drop that pair, and dropping the 80-point false positive would require a cutoff above 80. Lowering the cutoff leaves the missed alias outside review because blocking happens first. The blocking counts describe the supplied sample. Larger blocks can still lead to quadratic pair counts. [Blocking rules](decisions/0016-match-candidate-blocking.md), [trial scoring](decisions/0017-match-scoring-signals.md)

## M5 latest lab cohort verification

- Applied migrations 0022–0024 to the local test and development databases. The backend cohort routes save private definitions and execution snapshots, paginate snapshot rows, and stream CSV.
- The MySQL integration test exercised LAB-001 and LAB-002 through the authenticated cohort API. It also verified linked source records, an invalid newer observation, inclusive dates, a missing result, nesting, and parameter ordering. After adding a newer valid observation and changing a source name, the original count and CSV stayed fixed while a fresh run selected the updated cohort. [Cohort integration test](../backend/tests/integration/cohorts.test.ts)
- On local MySQL 8.4.13 with the supplied 1,000 active patients and 31,360 accepted observations, the compiled January HBA1C example matched 67 patients. The read-only `EXPLAIN ANALYZE` of the patient selection reported about 96.6 ms at the root for this run. It showed 1,000 dependent lab lookups and used indexes for the source patient, encounter, and observation joins. The plan sorted the eligible observations before taking the latest. This measurement covers the sample filter query. Snapshot writes, export, and the full dataset require separate measurements.

## Core algorithms and boundaries

- **Patient matching.** Normalize name parts and compute Levenshtein distance with a two-dimensional table of insertion, deletion, and substitution costs. For name lengths *m* and *n*, the table uses O(mn) time and space for nonempty, unequal inputs. Indexed blocks reduce the number of pairs sent to scoring. A block can still produce a quadratic number of candidate pairs as it grows. The score supports a human review decision. Source record IDs and clinical provenance survive a confirmed link. [Name scorer](../backend/src/matches/owner-scorer.ts) · [Sample matching evidence](#m4-match-scorer-verification)
- **Medication coverage.** Convert dispensings for one medication into inclusive intervals, clip each to the reporting window, sort by start date, then merge overlapping or adjacent intervals with a linear scan. Sorting dominates at O(n log n) for *n* dispensings and an O(n) interval array. A supply of *N* days ends on `dispense_date + N − 1`. The public overlap example yields 41 unique days. [Coverage algorithm](../backend/src/coverage/count-days-covered.ts) · [Boundary verification](#m5-demographic-rules-and-coverage-verification)
- **Cohort expressions.** Compile a bounded expression tree to parameterized SQL. The compiler visits each node and copies its SQL and parameters into ancestor groups, so nesting affects compilation cost. The API caps expressions at 64 nodes and eight levels. Database execution cost depends on the patient rows, predicate, and indexed lookups. Latest observations use the clinical date, then the observation ID, both descending. [Compiler walkthrough](#cohort-compiler-walkthrough) · [Measured plans](benchmark.md#query-plans)

## Cohort compiler walkthrough

1. The request validator reads each JSON node. It checks group operators, test codes, date windows, and comparison values before anything becomes part of a SQL statement. [Expression validation](../backend/src/cohorts/validate-expression.ts)
2. A `latestLab` node compiles to a subquery correlated to the current patient. It follows that patient's linked source records through encounters to accepted observations, then narrows to the requested test code and clinical dates.
3. The subquery orders observations by clinical date and then observation ID, both descending, and returns one value. The surrounding condition compares that value to the threshold. A missing value becomes false. This lets a newer low value exclude a patient who has an older high value.
4. A group compiles each child in order. It joins the child predicates using the group's operator, wraps them in parentheses, and appends each child's bound values in the same order. That keeps `A AND (B OR C)` grouped and each `?` paired with its value. [Compiler](../backend/src/cohorts/compile-expression.ts)
5. The execution applies that predicate to active patients and copies the matches into snapshot rows in one transaction. The page and CSV routes read the saved rows in patient-ID order. Running the saved expression again creates a new snapshot. [Cohort queries](../backend/src/cohorts/queries.ts)

## M5 demographic rules and coverage verification

- Demographic predicates use the same source record as patient search and the cohort result display. Age uses completed years at the benchmark date. Appointment and visit rules use all linked sources. The missed-appointment condition looks for an eligible row with `EXISTS`. The no-visit condition uses `NOT EXISTS` over the inclusive lookback, so it also includes a patient with no encounters at all.
- The MySQL integration test verified a patient on their 18th birthday, a conflicting source alias, a missed appointment on the reference date, and later appointments. It also verified that a visit exactly 120 days earlier excludes the patient from a no-visit cohort while a visit 121 days earlier permits them to qualify. A future visit does not affect the benchmark.
- The authenticated medication endpoint resolves earlier IDs, selects fills for one medication across the patient's linked facilities, then passes them to the interval-merge function. MED-001 returned 41 days and the clipped window returned 12 days through the API. The integration test also verified empty data and invalid requests. [MySQL integration test](../backend/tests/integration/cohorts.test.ts) · [Coverage query](../backend/src/coverage/queries.ts) · [Interval-merge tests](../backend/tests/unit/count-days-covered.test.ts)

## M6 monitoring and analytics verification

- Applied migrations 0025–0029 to the local test and development databases. The source import transaction queues affected keys, and the refresh worker commits each derived result with queue removal. Rule creation queues a backfill. A repeated key leaves one pending refresh. [Refresh queue decision](decisions/0022-monitoring-refresh-queue.md)
- The evaluator sorts qualifying observations by clinical date, groups same-day observations, then advances two pointers over the inclusive window. It emits one trigger for a qualifying clinical date and records the count and the most recent observations needed to reach the rule's minimum. The unique alert key is rule, patient, and date. Acknowledging an alert preserves the facts reviewed on subsequent refreshes. [Rule evaluator](../backend/src/monitoring/evaluate-rule.ts)
- Ran backend `typecheck`, `lint`, and `build`. All 17 unit tests and all 11 MySQL integration checks and subtests passed. The import recovery test verified one patient key and one facility-day key for the 50,000-row retry. The refresh test verified competing claims, rollback, delayed retry, acknowledgement replay, and clinical-date backfill. Its incremental per-day counts matched a full query over the fixture source tables. [Refresh integration test](../backend/tests/integration/refresh.test.ts)
- On local MySQL 8.4.13, `worker:refresh -- --seed` followed by `worker:refresh -- --drain` processed 10,134 keys for the supplied sample with zero pending or failed keys. The 9,135 facility-day rows matched the source counts through the benchmark date for 8,000 encounters, 31,360 observations, 2,800 appointments, and 716 missed appointments. This run used the supplied sample.

## M7 React workspace verification

- The React workspace connects sign-in, invitation acceptance, account permissions, population reporting, patient timelines and medication coverage, cohort building and export, match review, imports and jobs, and simulation alerts. Vite proxies API requests from the same origin. Access tokens live in memory, and the backend refresh cookie restores the session on reload. [Local startup](../README.md#local-development)
- Frontend `typecheck`, `lint`, and `build` passed. A React render check exercised the six screens and sign-in, including loading, populated overview, and empty patient states.
- The built Vite preview reached the live Express API on an isolated MySQL fixture. HTTP checks covered sign-in failure, refresh-cookie rotation, facility summaries and trends, patient pagination and timelines, nested cohort execution and CSV, match rejection, file import and job completion, alert acknowledgement, invitation redemption, viewer permissions, and sign-out.
- The owner confirmed sign-in works in the browser. Cohort and import browser checks remain open. Those workflows passed the live API checks on the isolated fixture.

## M8 benchmark verification

- The isolated MySQL 8.4.13 benchmark used the full seed-42 CSVs. All six digest checks, job totals, destination counts, and reject-ledger counts reconciled. The import processed 11,950,030 rows in 1,728.31 seconds at 6,914 rows/s. Peak worker RSS was 128.30 MiB.
- The run measured patient search, timeline, and cohort snapshot p50/p95 latency and one full cohort execution. It captured three query shapes with `EXPLAIN ANALYZE`, plus a timeline comparison using an index hint and a cohort comparison using a candidate index. [Benchmark report](benchmark.md) · [Execution plans](benchmark-plans.txt)

## Submission setup verification

- Attempted `npm ci` for both packages in a clean copy. A required tarball was missing from the offline cache, and registry access failed on retry. Runtime verification used the workspace's installed dependencies. A clean install still needs a registry-enabled environment.
- On Windows with Node 22.23.2 and a separate loopback MySQL 8.4.13 instance, applied all 29 migrations to empty development and test schemas using the grants in the README. A second development migration run reported all migrations already applied. The bootstrap command created the first local administrator.
- The sample uploader and import worker processed all six files with 47,190 inserts and 640 rejected observations. All six original CSV digests matched `SHA256SUMS.txt`.
- The refresh worker drained 10,134 sample keys with zero pending or failed. Requests through the Vite proxy verified sign-in, reviewer and import permission grants, the patient timeline, facility reporting, and a cohort of 67 matching patients.
- `npm --prefix backend test` passed all 17 unit tests. The MySQL integration runner passed all 11 checks and subtests on the new test schema, including the 50,000-row retry and concurrency case. Both production builds passed.

## Next checkpoint

The cohort and import browser checks can be part of the demo rehearsal. The [submission checklist](requirements.md#evidence-and-submission) tracks the repository handoff, recording or live demonstration, and technical walkthrough.

For the review walkthrough, explain how a job lease and claim token work together to prevent a replaced worker from committing a batch. Explain how a review can change the patient links while the original facility and clinical records stay attributable.

## Evidence to record at each checkpoint

- List completed checklist IDs and link the corresponding tests, decisions, and artifacts.
- Record commands run, fixture versions or seeds, expected and observed counts, and failure-path results. For performance claims, specify workload and capture actual measurements and SQL plans. Keep the full-scale workload outside routine verification.
- State any unresolved requirement or limitation honestly. If the assessment schedule tightens, prioritize correctness and evidence for ingestion, matching, and cohorts.
