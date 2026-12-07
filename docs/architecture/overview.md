# HealthIQ architecture and foundation audit

## Implemented architecture

HealthIQ uses React and TypeScript, Express on Node.js, and MySQL 8 with InnoDB. The API and three worker commands run as separate processes. [Setup](../../README.md#local-development) · [Requirements](../requirements.md)

```mermaid
flowchart LR
    S["Synthetic CSV / JSON"] --> API["Express API"]
    UI["React UI"] <-->|"Authenticated HTTP"| API
    API -->|"Stream upload"| U["Shared upload directory"]
    API <-->|"Serve reads, save cohorts, enqueue work"| DB[("MySQL 8")]
    U --> I["Import worker"]
    I <-->|"Claim jobs, write batches and refresh keys"| DB
    M["Match worker"] <-->|"Claim scans, score candidate pairs"| DB
    R["Refresh worker"] <-->|"Recalculate totals and alerts"| DB
```

| Component | Responsibility |
| --- | --- |
| React | Render the six assessment screens with API-backed filters and paginated results. Display import/job progress, match evidence, and simulation-only alerts with loading, empty, error, and success states. |
| Express API | Own HTTP inputs and responses, authentication and role checks, authorization for exports and state changes, audit events, and error formatting. Serve read requests and submit costly work for asynchronous execution. |
| Upload storage | Keep the original bytes available across process restarts. Record a source identifier, file metadata and hash, and a durable location. Stream data with bounded memory. |
| Import worker | Claim import jobs atomically, validate bounded batches, write accepted rows and rejects, and persist progress and attempt history. |
| Match and refresh workers | Run reviewer-requested matching scans. Process queued refresh keys for monitoring rules and facility-day totals. |
| MySQL | Store normalized clinical facts, source identities and provenance, import rejects, audit events, job state, match review data, saved cohorts, alerts, and incremental daily or facility aggregates. Enforce integrity with keys and transactions. |

### Data flow

1. The API streams CSV or JSON to the shared upload directory and records a source file and import job. The import worker commits bounded batches and advances the checkpoint in the same transaction. The job lease and claim token let a replacement worker resume after a crash and stop the prior claimant from committing further work. [Import storage and jobs](../decisions/0008-import-storage-and-jobs.md) · [Recovery test](../implementation-plan.md#m3-import-verification)
2. Resolve foreign keys to source entities and preserve stable source identifiers, clinical dates, received dates where supplied, and provenance. Treat an invalid row, a duplicate row inside an upload, a replay of a committed batch, and a different payload under the same identifier as distinct cases. Reconcile accepted/rejected counts with the source and keep job state truthful across retries.
3. Reviewers start a background scan that compares indexed groups of facility source records and records eligible candidates. A confirmed review links those sources under a shared patient, who counts once and has a combined timeline. Pending and rejected candidates leave patient grouping in place. Each clinical fact keeps its relationship to its original source. [Human review decision](../decisions/0004-human-review-for-patient-matches.md), [reviewer-triggered scan](../decisions/0018-reviewer-triggered-match-scans.md)
4. Patient search resolves earlier HealthIQ IDs to the active identity. The timeline uses clinical dates and preserves the original facilities. The cohort API evaluates the validated expression and writes a snapshot, then serves the same rows for pages, counts, and exports. [Patient timeline](../decisions/0014-patient-timeline.md) · [Cohort snapshots](../decisions/0021-cohort-result-snapshots.md)
5. Clinical imports and reviewed identity changes enqueue affected refresh keys. A refresh transaction commits the facility-day total or patient alert results together with queue removal. A late clinical record can trigger a recalculation for its original date. [Refresh queue](../decisions/0022-monitoring-refresh-queue.md) · [Full recalculation check](../implementation-plan.md#m6-monitoring-and-analytics-verification)

The measured plans cover facility-filtered patient search, timeline observations, and a cohort using the latest observation. The benchmark compares actual timings and row counts with an index ignored for the timeline and a candidate index added for the cohort. [Measured query plans](../benchmark.md#query-plans)

### Foundation design history

This table records the original design options. The [accepted decision records](../decisions/README.md) describe the choices used by the implementation.

| ID | Recommendation | Alternative and trade-off |
| --- | --- | --- |
| D1 · Runtime and TypeScript | Keep the tested Node 22 line and React/Vite setup, align Node types with the chosen runtime, enable explicit strict project settings, and migrate backend entry points in place to strict TypeScript. Compile backend builds with `tsc` and choose a compatible watch workflow. | Keep backend ESM JavaScript with `checkJs` initially. That has a smaller transition but delays a consistent TypeScript runtime/build contract. A TS watch runner can simplify development and adds a dependency. |
| D2 · Database and migrations | Use MySQL 8.4/InnoDB, a bounded per-process `mysql2/promise` pool, parameterized SQL, and checked-in versioned SQL migrations. Use an explicit migration command with an applied-version ledger and serialized execution. Preserve date-only values and verify collation for deterministic identifier ordering. | A small migration tool reduces custom bookkeeping but adds a dependency. An ORM can handle mapping and migrations but adds complexity for streamed batches, hand-tuned cohort SQL, indexing evidence, and transaction control. MySQL DDL can implicitly commit, so document recovery from partially applied migrations. [MySQL2 pooling](https://sidorares.github.io/node-mysql2/docs/examples/connections/create-pool), [prepared statements](https://sidorares.github.io/node-mysql2/docs/documentation/prepared-statements), [MySQL implicit commits](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html) |
| D3 · Local infrastructure | Use a dedicated local database and non-root user. Use the existing native MySQL where appropriate and consider a MySQL-only Compose profile with a pinned version, named volume, health check, and loopback binding for reproducibility. Keep both apps runnable on the host. | Native MySQL has the fewest prerequisites here. Compose simplifies version and fixture parity across machines and adds container tooling and local port/volume management. [Docker Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/) |
| D4 · Entity model and provenance | Store facility source identities separately from HealthIQ patients and attach clinical facts to their source records. Earlier HealthIQ IDs resolve to the active patient. [Clinical schema](clinical-schema.md) | A self-reference on the patient table keeps ID resolution in one table. A separate alias table would give active patients their own table and add an extra lookup path. |
| D5 · Upload and job lifecycle | Use a MySQL-backed job table and a separate worker with transactional claims, expiring leases, and batch checkpoints. Stream CSV and JSON arrays from the local development store. [Import storage and jobs](../decisions/0008-import-storage-and-jobs.md) | Use a private R2 bucket when the API and worker deploy as separate Render services. Both services need access to the same stored upload. |
| D6 · HTTP contracts | Use copy-and-share links for invite-only accounts and 45-minute JWT access tokens with a three-day sign-in window. Verify current permissions in MySQL for sensitive writes. Support patient search by ID and name with facility filtering. Define audit fields, stable pagination, match decisions, and cohort save/export. [Patient permissions](../decisions/0010-individual-accounts-and-patient-permissions.md), [Invite-only accounts](../decisions/0011-invite-only-accounts.md), [JWT access tokens](../decisions/0012-jwt-access-tokens.md), [Patient search](../decisions/0013-patient-search.md) | Ordinary reads can use JWT claims without an authentication lookup and may honor older permissions for the remaining token lifetime. Cursor pagination needs a deterministic sort and cursor contract. Snapshot cohort results simplify consistency and use additional storage. |
| D7 · Algorithm and analytics policy | The owner designs the core algorithms. Use the approved [cross-facility blocking rules](../decisions/0016-match-candidate-blocking.md) and [scoring signals](../decisions/0017-match-scoring-signals.md). Review score weights and thresholds, coverage conventions, cohort grammar and time semantics, monitoring rules, and aggregate invalidation using the public fixtures and measured evidence. | Different blocking, query, and refresh strategies trade accuracy or freshness against CPU, query cost, and complexity. Evaluate them against deterministic cases before choosing. |

## Local foundation audit at M0

This audit captures the scaffold before M1. For current setup commands, see the [local development guide](../../README.md#local-development).

The workspace is a supplied assessment package. It has independent `frontend/` and `backend/` packages with separate npm lockfiles and existing `node_modules/`. The backend has `index.js`, six middleware files under `middlewares/`, and empty `config/`, `controllers/`, `models/`, and `routes/` directories. The frontend has `src/`, `public/`, Vite, TypeScript, ESLint, and Tailwind configuration. The root README describes the supplied package, and `frontend/README.md` is the Vite template. The two official DOCX files, dataset, manifest, checksums, and public test case JSON are present.

| Area | Observed and recommended action |
| --- | --- |
| Node and scripts | Observed Node `22.23.2` and npm `12.0.2`. The frontend has `dev`, `build` (`tsc -b && vite build`), `lint`, and `preview`. The backend has `dev` and `start` on its ESM entry point plus a placeholder `test`. `dev` now uses Node watch mode because Nodemon was only available globally. Run each package from its directory or via `npm --prefix`. Document an agreed Node version and build/start paths during D1. [Node.js watch mode](https://nodejs.org/download/release/v22.16.0/docs/api/cli.html#--watch) |
| TypeScript and styling | The frontend uses Vite's React and Tailwind plugins and two referenced TypeScript configs. The configs leave strictness implicit, the installed Node type declarations are for Node 24, and the Tailwind theme file has no explicit stylesheet reference in the current scaffold. Make strictness and supported Node types explicit when adopting the common baseline. Verify styling when first used. The missing `App.css` import was removed to unblock the build. The backend has no TS setup, build, or typecheck script. |
| Backend scaffold | Express mounts JSON parsing, cookies, Helmet, rate limiting, logging, and error middleware. The CORS import is present without an origin policy. The server still has scaffold-level configuration. `/api/health` now reports process liveness and the unconfigured database. Port 4000 was served by another local process during inspection, so use a free `PORT` when needed. The unused auth/upload/validation middleware references absent models or packages and assumptions from a different application. The upload code buffers files in memory. Review unused dependencies and middleware in place before relying on them. |
| Configuration | `frontend/.env` is empty. The backend local env and example list `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`. Centralize runtime validation for server and DB settings, with safe defaults for local-only values such as the HTTP port. Keep usable credentials outside templates and browser configuration. Add a frontend example when a public API setting is needed, or use a Vite development proxy under D6. |
| MySQL and migrations | The Windows `MySQL84` service is running and its installed binary reports `8.4.13`. Docker was unavailable on PATH. No app SQL connection, migration scripts, or project database were verified. Choose D2/D3, provision an isolated local database, verify the runtime version with SQL, and exercise migration status, initial apply, and repeat apply. Use a bounded pool, hold one connection per transaction, and release it on every path. |
| Logging and errors | The scaffold logs timestamps and request URLs, assumes one trusted proxy, exposes stack details outside production, and contains Mongoose-specific error branches. Define explicit proxy behavior and request/job correlation. Log structured outcomes, duration, status, and stable error codes. Redact secrets and source payloads. Centralize HTTP errors, map database failures deliberately, and keep durable audit events distinct from service logs. |
| Testing | The public JSON is a fixture. No automated suite or frontend test script is configured, and `backend`'s `npm test` exits 1 by design. Start with the Node test runner and HTTP smoke tests. Use an isolated real MySQL schema for migration, integration, and concurrency checks. Separate deterministic unit tests from full-scale imports and benchmarks. Add frontend component tooling when the UI work requires it. [Node.js test runner](https://nodejs.org/download/release/latest-jod/docs/api/test.html) |
| Lint and formatting | Frontend ESLint runs successfully. The backend has no lint or format script. Extend the established ESLint/TS approach after D1 and agree a small repository-wide formatting convention before introducing a formatter or bulk rewrites. |
| Git and ignored paths | Neither the root nor the app directories are Git worktrees. The machine has Git and user-level identity settings. There is no repo-local configuration or remote to inspect. The existing app ignores are preserved. The new root ignore covers env variants, build/dependency outputs, coverage, local state, generated datasets, uploads, and local volumes. The supplied data and fixtures remain eligible for tracking. A root attribute disables Git line-ending conversion for source CSVs to preserve their checksums across systems. Review staged paths when initializing Git. |

### Installed direct dependencies

The versions below are from `npm ls --depth=0` on the installed working packages. Use the package lockfiles for complete resolved trees and the manifests for requested ranges.

- **Frontend runtime** — React and React DOM 19.3.1, Vite Tailwind plugin and Tailwind PostCSS plugin and Tailwind CSS 4.3.5, TanStack React Query and devtools 5.108.1, Axios 1.21.1, classnames 2.5.1, date-fns 4.4.0, framer-motion 14.14.0, lucide-react 1.77.0, PostCSS 8.5.33, prop-types 15.8.1, radix-ui 1.8.1, react-hot-toast 2.6.1, react-icons 5.7.0, react-intersection-observer 11.0.1, react-router-dom 7.18.6, vite-plugin-svgr 5.2.0, web-vitals 6.2.3.
- **Frontend tooling** — Vite 8.3.8, React Vite plugin 6.3.0, TypeScript 6.0.3, ESLint 10.15.0, @eslint/js 10.0.1, typescript-eslint 8.73.0, eslint-plugin-react-hooks 7.1.1, eslint-plugin-react-refresh 0.5.8, globals 17.14.0, @types/node 24.19.2, @types/react and @types/react-dom 19.3.0. The installed tree shows extraneous `@emnapi/core`, `@emnapi/runtime` and `@emnapi/wasi-threads` 2.0.0-beta.2, `@napi-rs/wasm-runtime` 1.2.6, and `@tybys/wasm-util` 0.10.5. Verify clean lockfile installs before diagnosing those extras as manifest issues.
- **Backend** — Express 5.3.0, bcryptjs 3.0.3, body-parser 2.4.0, cookie-parser 1.4.7, cors 2.8.6, dotenv 18.0.10, express-rate-limit 8.7.5, helmet 8.3.0, http 0.0.1-security (Node supplies the HTTP module), jsonwebtoken 9.0.3, mammoth 1.13.0, mongoose 9.13.0, nanoid 6.0.2, nodemailer 10.6.1, paystack-node 0.3.0, qrcode 1.5.4, validator 13.15.35, xlsx 0.18.5. Some packages belong to the inherited scaffold. Review their use before removing them. No SQL driver is installed.

### Verified baseline

- `npm --prefix frontend run build` and `npm --prefix frontend run lint` passed. `npm --prefix frontend run dev` served the entry page and transformed `App.tsx` on an isolated port.
- `node --check backend/index.js` passed. `npm --prefix backend run start` and `npm --prefix backend run dev` each returned HTTP 200 for `/` and `/api/health` on isolated ports. The health response reported the database as unconfigured. A second process on an occupied port reported `EADDRINUSE` and exited 1.
- `npm --prefix backend test` exited 1 from its placeholder script. No product integration tests, SQL plans, or load benchmarks were run during this foundation audit.
- The six source CSVs matched `SHA256SUMS.txt`. A read-only check of the benchmark observation rules reconciled 32,000 rows into 31,360 valid and 640 rejected. Git ignore and attribute rules were checked using a temporary Git directory.

### Recommended layout as modules arrive

```text
frontend/                 # Independent app, Vite and frontend test configuration
  src/
    features/             # UI modules by screen or workflow
    api/                  # HTTP client and response types
backend/                  # Independent API and worker package
  src/
    config/               # Validated runtime settings
    db/                   # Pool and transaction setup
    http/                 # App, server, routes and shared HTTP middleware
    modules/              # Ingestion, patients, cohorts, coverage, alerts, analytics
    jobs/                 # Worker process, claims and lifecycle
  migrations/             # Versioned MySQL SQL migrations
  scripts/                # Migration, seed and generator entry points
  tests/                  # Backend unit, integration and concurrency tests
data/                     # Unchanged assessor-supplied source files and manifest
tests/                    # Public cases and assessment-level verification as needed
docs/                     # Requirements, plan, architecture, decisions and learning
```

Build directories only when their first responsibility is implemented. Keep generated datasets under `data/generated/` and local working files under `.local/` or the other paths covered by the root ignore.
