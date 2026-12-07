# HealthIQ engineering instructions

## Sources and scope

- Read the [technical assessment](HealthIQ_Developer_Technical_Assessment.docx) and [data specification](HealthIQ_Data_Specification_for_Developer.docx) before proposing implementation. Use the [requirements checklist](docs/requirements.md), checked-in source fixtures, and public acceptance cases to trace work to the official requirements. Surface ambiguities and discrepancies with their source references.
- Use React with TypeScript, Node.js with Express, and MySQL 8 as the primary database. Prefer strict TypeScript in both services. Keep the frontend and backend independently runnable. Evaluate Redis/BullMQ or another service only if it addresses a demonstrated need and the owner approves it.
- Preserve the supplied source data and capture provenance for imported records and rejects. Use synthetic data only. Present monitoring rules and alerts as simulation-only analytical examples. Clinical diagnosis and treatment recommendations are out of scope. Route potential patient matches to human review. A score alone must never merge identities.
- Prioritize correctness, SQL performance, reliability, and explainable algorithms ahead of decorative frontend work. Use live API results.

## Engineering and collaboration

- Prefer simple, modular code with explicit responsibilities. Reuse proven repository conventions and dependencies. Explain and get approval for significant changes to dependencies, architecture, database design, or established conventions before implementation.
- Validate external input at runtime. Handle failures explicitly and make rejects, retries, and partial failures visible. Use parameterized SQL for values and allowlisted SQL identifiers or operators. Preserve invariants when operations run concurrently or are retried.
- **Learning mode** explains unfamiliar concepts, explores alternatives, and involves the owner in implementation.
- **Collaborative mode** is the default for substantial tasks. Propose a plan, explain alternatives and trade-offs, seek approval for significant decisions, then implement and verify in checkpoints.
- **Delegation mode** is for familiar, low-risk infrastructure and boilerplate that can be completed independently. Make routine, reversible decisions without asking about trivial details.
- The owner develops and defends the core string-similarity/edit-distance, interval-merging, and cohort-expression/SQL-compilation logic. Do not independently implement or replace these algorithms unless the owner explicitly requests implementation. Default to teaching, pseudocode, worked examples, edge-case analysis, test ideas, and review of the owner's implementation. The assessment requires independent implementation and explanation. Do not substitute a library for core logic.

## Verification

- Write meaningful unit and integration tests, including failure paths. Use deterministic algorithm fixtures and automated concurrency and recovery tests where required. Keep full-scale data generation and performance runs separate from routine unit tests.
- Run the relevant checks and report commands and actual outcomes. Base optimization claims on MySQL `EXPLAIN ANALYZE` for the relevant queries. Record the benchmark workload, dataset size, environment, and measured results. Never fabricate a passing test, a query plan, or a benchmark.

## Repository safety and review

- Keep secrets in environment-based configuration and out of Git. Keep generated datasets, local database volumes, and temporary uploads ignored. Commit only when asked. Get explicit approval before destructive database operations or deploying to or accessing production systems.
- After substantial implementation, summarize what changed, why it was chosen, important architectural decisions, concepts the owner should be able to explain, verification performed, and remaining limitations. Explain unfamiliar concepts at the depth needed for the technical walkthrough.
