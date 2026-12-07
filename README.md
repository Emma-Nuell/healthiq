# HealthIQ

HealthIQ imports synthetic clinical records from multiple facilities, puts potential duplicate patients up for human review, and builds a cross-facility timeline. The React workspace also supports cohort queries and CSV export, medication coverage, facility reporting, and simulation alerts. All included data and monitoring examples are synthetic.

- [Architecture and data model](docs/architecture/overview.md) · [Clinical schema](docs/architecture/clinical-schema.md)
- [Requirements and test evidence](docs/requirements.md) · [Algorithm and recovery verification](docs/implementation-plan.md)
- [Full-scale benchmark](docs/benchmark.md#measured-results) · [MySQL execution plans](docs/benchmark-plans.txt)

## Local development

Use Node 22.18 or later on the Node 22 line and a local MySQL 8.4 server. From the repository root, install each app independently.

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
```

Create the development and test databases once using a local MySQL administrative account. Use separate credentials and restrict each account to its own database. Replace the placeholders locally. If the databases and accounts already exist, use those credentials.

```sql
CREATE DATABASE healthiq_dev CHARACTER SET utf8mb4;
CREATE DATABASE healthiq_test CHARACTER SET utf8mb4;

CREATE USER 'healthiq_dev'@'127.0.0.1' IDENTIFIED BY '<dev password>';
CREATE USER 'healthiq_test'@'127.0.0.1' IDENTIFIED BY '<test password>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES
    ON healthiq_dev.* TO 'healthiq_dev'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES
    ON healthiq_test.* TO 'healthiq_test'@'127.0.0.1';
```

Copy [backend/.env.example](backend/.env.example) to `backend/.env.local` and fill in the development database credentials. Set `AUTH_JWT_SECRET` before starting the API if you plan to sign in. Set `IMPORT_ADMIN_TOKEN` if you plan to run the local sample uploader. Create `backend/.env.test` from the same template with the test credentials and test schema name. Process environment values take precedence. The backend uses the file named by `HEALTHIQ_ENV_FILE` when set, then looks for `.env.local` and `.env` in that order.

```powershell
npm.cmd --prefix backend run migrate -- status
npm.cmd --prefix backend run migrate
npm.cmd --prefix backend run dev
```

In a separate terminal, start the frontend with `npm.cmd --prefix frontend run dev`. The backend binds to `127.0.0.1:4000` by default. Set `PORT` to a free local port if needed. A compiled backend can be run with `npm.cmd --prefix backend run build` followed by `npm.cmd --prefix backend start`.

Open the URL printed by Vite and sign in with a [named account](#set-up-local-accounts). The frontend proxies `/api` to `http://127.0.0.1:4000` so the browser can keep the refresh cookie on the frontend origin. If the API uses a different port, set `HEALTHIQ_API_TARGET` in the frontend terminal before starting Vite. Keep the backend and the workers for imports, match scans, and analytics running when demonstrating those workflows.

The backend's `GET /api/health` checks process liveness. `GET /api/ready` checks whether a pooled connection can execute `SELECT 1`. It returns HTTP 503 when the check fails.

### Load a local demo

1. [Import the six supplied CSVs](#import-the-supplied-csvs). An empty database should receive 47,190 inserted rows and 640 rejected observations.
2. Run `npm.cmd --prefix backend run worker:refresh -- --drain` to populate the dashboard from the imported clinical events. Use `npm.cmd --prefix backend run worker:refresh` in a separate terminal for ongoing refreshes.
3. [Bootstrap a named account](#set-up-local-accounts) and sign in. To try match review or browser uploads, use **Account access** to grant your account ID **Reviewer** and **Import administrator** permissions. The bootstrap command prints the account ID. Run `npm.cmd --prefix backend run worker:matches` in a separate terminal before requesting a scan.

### Checks and migrations

```powershell
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run build
npm.cmd --prefix backend run typecheck
npm.cmd --prefix backend run lint
npm.cmd --prefix backend test

$env:HEALTHIQ_ENV_FILE = '.env.test'
npm.cmd --prefix backend run migrate -- status
npm.cmd --prefix backend run migrate
npm.cmd --prefix backend run migrate
npm.cmd --prefix backend run test:integration
Remove-Item Env:HEALTHIQ_ENV_FILE
```

Migration files are ordered by their four-digit version prefix. Each file contains one SQL statement. The first migration creates the ledger. Applied entries record the filename, SHA-256 checksum, and UTC completion time. The runner serializes migration commands per database. A pending entry for a later migration signals that execution did not confirm completion. Inspect the database state before reconciling it, because MySQL DDL can implicitly commit. Add new migration files for subsequent changes and keep applied files intact.

The development guide and checklist live in [docs/implementation-plan.md](docs/implementation-plan.md) and [docs/requirements.md](docs/requirements.md).

### Import the supplied CSVs

Apply the backend migrations. For the local sample uploader, set `IMPORT_ADMIN_TOKEN` in the ignored backend environment file to a random URL-safe secret of at least 32 characters. Named account imports use a JWT and require current import administrator permission. In production, imports use named accounts. The API and worker share `.local/uploads/` by default. Set the same `IMPORT_UPLOAD_DIR` for both processes when using a different folder.

Start the API, start the worker in a second terminal, and submit the six supplied files from a third terminal.

```powershell
npm.cmd --prefix backend run dev
npm.cmd --prefix backend run worker:imports
npm.cmd --prefix backend run import:sample
```

If you set a custom `PORT`, use it in both the API and sample uploader terminals. The sample command waits for each job before sending the dependent file. It loads facilities, source patients, encounters, observations, dispenses, and appointments in that order. Running it again reuses the existing jobs.

Use `POST /api/imports?source=<stable-source>&entity=<table>` with a raw request body, `X-File-Name`, and `Authorization: Bearer <token>`. Send `text/csv` with the supplied header order or `application/json` containing an array of records of one entity. The default file cap is 4 GiB and the record framing limit is 256 Ki characters. A new import returns HTTP 202 and an ID. An exact replay returns HTTP 200 and the same ID.

`GET /api/imports/:id` and `GET /api/jobs/:id` expose progress and attempt history. `GET /api/imports/:id/errors?after=0&limit=50` lists row rejections and returns a cursor for the next page. Record ordinals start at 1, excluding the CSV header. A completed job may contain row rejections. Its accepted total is inserted plus skipped, and its processed total is accepted plus rejected. For the supplied files, expect 47,190 inserted rows and 640 rejected observations on the first import into an empty schema.

### Set up local accounts

Set `AUTH_JWT_SECRET` in `backend/.env.local` to a random signing secret of at least 32 bytes. Use `AUTH_INVITE_URL` to specify the invitation page. Apply migrations and create the first account administrator. Enter the email address you want to use for local sign-in and a password of at least 12 characters and at most 256 UTF-8 bytes. The bootstrap command accepts credentials from the process environment and runs once on an empty account table.

```powershell
$healthIqAdmin = Get-Credential -Message 'Choose your local HealthIQ email and password'
$env:BOOTSTRAP_ADMIN_EMAIL = $healthIqAdmin.UserName
$env:BOOTSTRAP_ADMIN_PASSWORD = $healthIqAdmin.GetNetworkCredential().Password
try { npm.cmd --prefix backend run auth:bootstrap } finally {
  Remove-Item Env:BOOTSTRAP_ADMIN_EMAIL, Env:BOOTSTRAP_ADMIN_PASSWORD
  Remove-Variable healthIqAdmin
}
```

`POST /api/auth/login` accepts `{email, password}` and returns a bearer access token valid for up to 45 minutes. `POST /api/auth/refresh` uses the HttpOnly refresh cookie, rotates it, and issues a token reflecting current permissions within the three-day sign-in window. `POST /api/auth/logout` ends renewal and sensitive writes from the session. The access JWT can still authorize ordinary reads until it expires.

The React **Account access** screen lets account administrators create and copy the 24-hour invitation links and grant or revoke reviewer and import administrator permissions by account ID. Invitees open the link to set their password and start as viewers. The same flows are available through `POST /api/auth/invitations`, `POST /api/auth/invitations/accept`, and `PATCH /api/auth/accounts/:id/permissions`.

### Patient and match review APIs

Send the access token as `Authorization: Bearer <token>`. Patient search accepts a numeric `id`, a `name` substring, a `facilityId`, an `after` cursor, and a `limit` on `GET /api/patients`. Exact search resolves earlier IDs. The facility filter applies to the whole active patient, including their linked records. `GET /api/patients/:id/timeline` accepts `cursor` and `limit` and returns clinical events newest first with their original facility and provenance. Use the server's `nextCursor` for the next page. Default page size is 50 and the maximum is 100. Lists return `nextCursor: null` on the final page.

Reviewers use `GET /api/patients/match-candidates` with optional `status`, `cursor`, and `limit`. `PATCH /api/patients/match-candidates/:id` accepts `{decision, reason}` with `decision` set to `confirm` or `reject`. A confirmed review links both patients under the lower active HealthIQ ID and keeps earlier IDs searchable. A rejected decision leaves the links in place.

Start `npm.cmd --prefix backend run worker:matches`. A reviewer can then start a background run with `POST /api/patients/match-runs` and check it with `GET /api/patients/match-runs/:id`. For a single queued scan, run `npm.cmd --prefix backend run worker:matches -- --once` after the reviewer has queued it. The worker applies the approved demographic weights, cutoff, and birth-date conflict rule to the name evidence from the Levenshtein scorer. [Trial scoring](docs/decisions/0017-match-scoring-signals.md), [scan policy](docs/decisions/0018-reviewer-triggered-match-scans.md), [sample results](docs/implementation-plan.md#m4-match-scorer-verification)

For medication coverage, use `GET /api/patients/:id/medication-coverage?medicationCode=SYN_MED_A&start=2025-01-01&end=2025-02-28`. The response contains `patientId`, `medicationCode`, `window`, and `coveredDays`. Earlier IDs resolve to the current patient, so the calculation includes fills from all linked facilities. Both dates are inclusive. A patient with no eligible fills has zero covered days.

For paginated lists, pass `nextCursor` back verbatim as `cursor` on timelines and match candidates, or as `after` on patient search, cohort results, analytics, and alerts. Import errors return `next_after` for the `after` parameter. Keep the resource and filters the same while paging, and stop when the response cursor is `null`. API errors return `error.code` and `error.message`. The `X-Request-Id` header correlates a response with service logs. Durable audit events record actions such as permission changes, match decisions, cohort executions, and alert acknowledgements.

### Cohort API

Sign in with a named account and send its access token. Post a name and expression to `/api/cohorts/execute`. A successful execution returns HTTP 201 and an object with `id`, `definitionId`, `referenceDate`, and `count`.

```json
{
  "name": "January lab example",
  "expression": {
    "kind": "latestLab",
    "testCode": "HBA1C",
    "operator": ">=",
    "value": 8,
    "window": { "start": "2025-01-01", "end": "2025-01-31" }
  }
}
```

- `GET /api/cohorts/definitions/:id` reads the saved definition. Post `{"definitionId": 1}` to `/api/cohorts/execute` with your actual definition ID to run it again.
- `GET /api/cohorts/:id/results` reads the snapshot identified by the execution ID. Set `limit` from 1 to 100 and pass `nextCursor` back as `after`. The count stays fixed across pages.
- `GET /api/cohorts/:id/export` streams the execution's CSV in the same patient-ID order. It escapes spreadsheet formula prefixes in text fields.

Definitions and executions belong to the account that created them. Runs execute synchronously. An expression can have up to 64 nodes and eight levels. The following examples can be combined in nested `AND` and `OR` groups.

| Condition | Example |
| --- | --- |
| Age in completed years on the benchmark date | `{"kind":"age","operator":">=","value":18}` |
| Date of birth | `{"kind":"dateOfBirth","operator":"<","value":"2000-01-01"}` |
| Source sex value | `{"kind":"sex","operator":"=","value":"F"}` |
| At least one missed appointment | `{"kind":"missedAppointment","window":{"start":"2026-10-01","end":"2026-11-01"}}` |
| No visit during the last 120 days | `{"kind":"noVisitWithin","days":120}` |

Age, date of birth, and sex use the display source record chosen by patient search. Lab, appointment, and visit rules use all currently linked records. The latest-lab, age, and date-of-birth comparisons accept `=`, `>`, `>=`, `<`, and `<=`. An omitted lab or appointment date window searches through the benchmark reference date. A missed appointment always has status `MISSED` and must be on or before that date. A visit exactly 120 days before the reference date counts as a visit in the lookback. These are synthetic filter examples. [Nested expression example](docs/decisions/0019-cohort-expression-structure.md) · [Compiler walkthrough](docs/implementation-plan.md#cohort-compiler-walkthrough)

### Monitoring and analytics API

Start the refresh worker after applying migrations. For data imported before the refresh queue was installed, seed the queue once. Use `--drain` to process ready work in a one-off run or omit the option to keep watching for new work.

```powershell
npm.cmd --prefix backend run worker:refresh -- --seed
npm.cmd --prefix backend run worker:refresh -- --drain
npm.cmd --prefix backend run worker:refresh
```

Monitoring rules and alerts are **simulation-only**. A reviewer can create a rule with `POST /api/monitoring/rules` and list rules with `GET /api/monitoring/rules`. For example, this rule looks for two qualifying observations within seven inclusive calendar days.

```json
{
  "name": "Synthetic repeated HGB",
  "testCode": "HGB",
  "operator": ">=",
  "threshold": 11,
  "minimumMatches": 2,
  "windowDays": 7
}
```

- `GET /api/alerts` supports `status=open|acknowledged`, `patientId`, `after`, and `limit`. Each alert includes the clinical date, count, and supporting observation IDs, dates, and values. A reviewer acknowledges it with `PATCH /api/alerts/:id` and `{"status":"acknowledged"}`.
- `GET /api/analytics/facilities` reports encounter, accepted observation, appointment, and missed appointment totals. `reportingDays` counts days with at least one accepted observation, and `daysInWindow` is the number of calendar days in the requested interval.
- `GET /api/analytics/trends` returns daily totals on dates with derived rows. Both analytics routes support inclusive `start` and `end`, optional `facilityId`, `limit`, and `after` from the previous page's `nextCursor`. The default is the 30 days through the benchmark date.
- `GET /api/analytics/refresh-status` returns pending and failed work counts. The alerts and analytics responses reflect the last completed refresh.

Use a named account access token for all these routes. A rule schedules a backfill over existing data for its test code. Imports schedule affected keys automatically. [Refresh queue decision](docs/decisions/0022-monitoring-refresh-queue.md)

### Generate synthetic datasets

Run from the repository root. The default profile is `fixture` and the default seed is `42`.

```powershell
npm.cmd --prefix backend run generate:data -- --profile fixture --seed 42
npm.cmd --prefix backend run generate:data -- --profile full --seed 42
npm.cmd --prefix backend run generate:data -- --profile development --seed 7 --name dev-seed-7 --duplicate-rate 0.08
```

| Profile | Facilities | Source patients | Encounters | Observations | Dispenses | Appointments | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `fixture` | 3 | 100 | 200 | 600 | 100 | 100 | 1,103 |
| `development` | 30 | 1,000 | 8,000 | 32,000 | 4,000 | 2,800 | 47,830 |
| `full` | 30 | 250,000 | 2,000,000 | 8,000,000 | 1,000,000 | 700,000 | 11,950,030 |

Each run writes the six source CSVs under `data/generated/<profile>-seed-<seed>`. Use `--name` for a new directory when repeating a run or changing rates. The generator writes `dataset_manifest.json` only after all six files finish. It includes the seed, row counts, anomaly counts, and file sizes and SHA-256 hashes. The same profile, seed, and rates reproduce the same files. File paths and runtime measurements are printed separately.

Defaults are 5% aliases, 10% blank contact tokens, and 3% demographic conflicts, measured against all source-patient rows. Late observations (10%) and invalid observations (2%) are measured against raw observation rows. The 15% overlap rate counts extra dispense rows deliberately paired with earlier base supplies. Counts are rounded to the nearest row. Use `npm.cmd --prefix backend run generate:data -- --help` for all six rate options. A demographic conflict requires an alias, and overlap and duplicate-observation scenarios each require a base row.

The data uses fictional identities and contact tokens. An alias may share a local number with its original at a different facility. Encounter dates and valid clinical observation dates run from 2024 through October 2026. Deliberately late observations arrive 30–90 days after their clinical date. The reference date is `2026-11-01`. Scheduled appointments can extend through December 2026, dispenses fall in 2025, and generated birth dates can span 1940–2016. Seven invalid observation patterns exercise missing and non-finite values, wrong units, future dates, unknown codes, duplicate IDs, and missing encounters.

The default fixture has five aliases, three demographic conflicts, and 12 invalid observations. Its first and 86th dispense rows represent January 1 for 30 days and January 20 for 22 days, the 41-day overlap case in the [public acceptance cases](tests/public_acceptance_cases.json).

### Full-scale benchmark

The Windows benchmark harness uses an isolated local MySQL instance and the standard import and API routes. The report includes measured row counts, throughput, memory, API latency, and query-plan comparisons. [Reproduction steps and measured results](docs/benchmark.md)

## Known limitations and future improvements

- **Benchmark coverage.** The full workload measured ingestion, patient and cohort reads, and cohort execution. The run ended with 281,080 derived-data keys queued. Multi-worker refresh and agreement with a full recalculation were verified on deterministic data. Refresh completion time at full scale remains unmeasured. [Benchmark scope](docs/benchmark.md#remaining-background-work)
- **Cohort execution.** The current API runs cohort selection and snapshot creation in one request. The measured full-scale cohort took 31.4 seconds, and the candidate index was tested in the benchmark schema. Background cohort execution and further query tuning are potential improvements. [Measured latency and plans](docs/benchmark.md#api-latency)
- **Patient view.** The overview summarizes up to 20 recent timeline events. The source contract covers encounters, observations, dispenses, and appointments. Allergy, diagnosis, blood type, and genetic records would require new source data. [Data dictionary](docs/requirements.md#source-data-and-generator)
- **Local services.** The supplied setup runs the API and import worker against a shared local upload directory. A deployment with separate machines would need shared durable upload storage. Analytics and alerts reflect completed refresh work, so results can lag after imports or rule changes. [Import storage](docs/decisions/0008-import-storage-and-jobs.md) · [Refresh queue](docs/decisions/0022-monitoring-refresh-queue.md)

## Contents
- `HealthIQ_Developer_Technical_Assessment.docx`: original technical assignment.
- `HealthIQ_Data_Specification_for_Developer.docx`: data dictionary, validation, scale targets and acceptance requirements.
- `data/*.csv`: small source-system simulation.
- `data/dataset_manifest.json`: counts and deliberately seeded quality issues.
- `tests/public_acceptance_cases.json`: disclosed edge cases.

## Usage
1. Read the Word files before implementation.
2. Load the six source CSVs using the system you build. Do not treat source tables as the final normalized schema.
3. Confirm accepted/rejected observation counts and implement the public acceptance cases.
4. Implement your own deterministic Node.js synthetic-data generator for the stated full-scale volumes.
5. Do not use real patient data or actual telephone numbers.

## File conventions
UTF-8 CSV with header row, comma delimiter, ISO dates `YYYY-MM-DD`. Blank optional contact tokens are legal.
Valid observations must have a parseable finite numeric value, correct test-code unit, and observed_at not after 2026-11-01.
Dates and dispense coverage endpoints are inclusive. See detailed specification for the full contract.
