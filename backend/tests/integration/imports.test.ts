import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { loadEnvironment, readDatabaseConfig } from "../../src/config/env.ts";
import { createDatabasePool } from "../../src/db/mysql.ts";
import { createApp } from "../../src/http/app.ts";
import { columns } from "../../src/imports/contract.ts";
import type { Entity } from "../../src/imports/contract.ts";
import { transaction } from "../../src/db/transaction.ts";
import { claimJob, findJob, lockClaim, LostLease } from "../../src/imports/jobs.ts";
import type { ClaimedJob } from "../../src/imports/jobs.ts";
import { processJob } from "../../src/imports/process-job.ts";
import { importRouter } from "../../src/imports/router.ts";
import { localUploadStore } from "../../src/imports/storage.ts";

async function removeOwnedFixtures(pool: Pool, source: string) {
  await transaction(pool, async (connection) => {
    const [jobs] = await connection.execute<RowDataPacket[]>(
      "SELECT job_id, source_file_id FROM import_jobs WHERE source_identifier = ?", [source],
    );
    const ids = jobs.map((job) => Number(job.job_id));
    const files = jobs.map((job) => Number(job.source_file_id));
    if (!ids.length) return;
    const keys = ids.map(() => "?").join(", ");
    const [patients] = await connection.execute<RowDataPacket[]>(
      `SELECT patient_id FROM source_patients WHERE source_file_id IN (${keys})`, files,
    );
    await connection.execute(`DELETE q FROM refresh_queue q JOIN facilities f ON f.facility_id = q.entity_id
      WHERE q.kind = 'facility_day' AND f.source_file_id IN (${keys})`, files);
    for (const table of ["observations", "appointments", "medication_dispenses", "encounters", "source_patients", "facilities"]) {
      await connection.execute(`DELETE FROM ${table} WHERE source_file_id IN (${keys})`, files);
    }
    for (const patient of patients) {
      await connection.execute("DELETE FROM refresh_queue WHERE kind = 'patient' AND entity_id = ?", [String(patient.patient_id)]);
      await connection.execute("DELETE FROM patients WHERE patient_id = ?", [patient.patient_id]);
    }
    for (const table of ["import_skipped_observations", "import_errors", "import_attempts", "import_jobs"]) {
      await connection.execute(`DELETE FROM ${table} WHERE job_id IN (${keys})`, ids);
    }
    await connection.execute(`DELETE FROM source_files WHERE source_file_id IN (${keys})`, files);
  });
}

test("streaming imports deduplicate 50,000 records and recover after killing a worker", { timeout: 60_000 }, async () => {
  process.env.HEALTHIQ_ENV_FILE ??= ".env.test";
  const settings = readDatabaseConfig(loadEnvironment());
  assert.match(settings.database, /_test$/);
  const pool = createDatabasePool(settings);
  const tempRoot = await realpath(tmpdir());
  const directory = await realpath(await mkdtemp(join(tempRoot, "healthiq-import-")));
  assert.equal(dirname(directory), tempRoot);
  const maxBytes = 10 * 1024 * 1024;
  const token = randomUUID().replaceAll("-", "");
  const store = localUploadStore(directory, maxBytes);
  const source = `import-test-${randomUUID()}`;
  const server = createServer(createApp({
    checkDatabase: async () => undefined,
    imports: importRouter(pool, store, { token, admin: "test-admin", maxBytes }),
    logger: { info() {}, warn() {}, error() {} },
  }));

  try {
    const [[waiting]] = await pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM import_jobs WHERE status IN ('queued', 'running')",
    );
    assert.equal(waiting.total, 0, "The integration queue must start idle");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const api = `http://127.0.0.1:${address.port}/api`;
    const authorization = { Authorization: `Bearer ${token}` };
    const upload = (entity: Entity, body: string, format: "csv" | "json" = "csv") =>
      fetch(`${api}/imports?source=${source}&entity=${entity}`, {
        method: "POST",
        headers: {
          ...authorization,
          "X-File-Name": `${entity}.${format}`,
          "Content-Type": format === "csv" ? "text/csv" : "application/json",
        },
        body,
      });

    const unauthenticated = await fetch(`${api}/imports/1`);
    assert.equal(unauthenticated.status, 401);
    await unauthenticated.text();
    const facility = `${source}-F`;
    const person = `${source}-P`;
    const encounter = `${source}-E`;
    const parents: [Entity, string][] = [
      ["facilities", `${facility},Test Clinic,North,CLINIC`],
      ["source_patients", `${person},${facility},1,Example,Patient,1990-01-01,F,,2024-01-01`],
      ["encounters", `${encounter},${person},${facility},2025-01-01,OUTPATIENT,`],
    ];
    for (const [entity, record] of parents) {
      const response = await upload(entity, `${columns[entity].join(",")}\n${record}\n`);
      assert.equal(response.status, 202);
      const { id } = await response.json();
      const job = await claimJob(pool);
      assert.ok(job);
      assert.equal(job.job_id, id);
      assert.equal(await processJob(pool, store, job), "succeeded");
      assert.equal((await findJob(pool, id))?.inserted_rows, 1);
    }

    const firstObservationId = `${source}-O1`;
    const observationsCsv = [
      columns.observations.join(","),
      ...Array.from({ length: 50_000 }, (_, index) =>
        `${source}-O${index + 1},${encounter},HBA1C,7.1,%,2025-01-01,`),
      "",
    ].join("\n");
    const submissions = await Promise.all([upload("observations", observationsCsv), upload("observations", observationsCsv)]);
    assert.deepEqual(submissions.map((response) => response.status).sort(), [200, 202]);
    const [first, second] = await Promise.all(submissions.map((response) => response.json()));
    assert.equal(first.id, second.id);
    assert.equal((await readdir(directory)).length, 4);

    const worker = spawn(process.execPath, ["src/imports/worker.ts", "--once"], {
      stdio: "ignore",
      env: { ...process.env, IMPORT_UPLOAD_DIR: directory },
    });
    const exited = once(worker, "exit");
    try {
      const deadline = Date.now() + 15_000;
      let observedCommit = false;
      while (Date.now() < deadline && worker.exitCode === null) {
        const progress = await findJob(pool, first.id);
        if (progress?.status === "running" && progress.processed_rows >= 500) {
          observedCommit = true;
          break;
        }
        await setTimeout(20);
      }
      assert.ok(observedCommit, "Expected a committed batch while the worker was running");
    } finally {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
      await exited;
    }
    const [[abandoned]] = await pool.execute<(RowDataPacket & ClaimedJob & { claim_token: string })[]>(
      "SELECT * FROM import_jobs WHERE job_id = ?", [first.id],
    );
    assert.equal(abandoned.status, "running");
    assert.ok(abandoned.processed_rows >= 500 && abandoned.processed_rows < 50_000);
    await pool.execute(
      "UPDATE import_jobs SET lease_until = UTC_TIMESTAMP(6) - INTERVAL 1 SECOND WHERE job_id = ?", [first.id],
    );
    const [left, right] = await Promise.all([claimJob(pool), claimJob(pool)]);
    assert.ok(Boolean(left) !== Boolean(right), "Only one replacement may claim the import");
    const replacement = left ?? right;
    assert.ok(replacement);
    assert.equal(replacement.job_id, first.id);
    assert.equal(replacement.processed_rows, abandoned.processed_rows);
    await assert.rejects(transaction(pool, (connection) => lockClaim(connection, {
      ...abandoned, token: abandoned.claim_token,
    })), LostLease);

    assert.equal(await processJob(pool, store, replacement), "succeeded");
    const jobResponse = await fetch(`${api}/jobs/${first.id}`, { headers: authorization });
    assert.equal(jobResponse.status, 200);
    const completed = await jobResponse.json();
    assert.equal(completed.processed_rows, 50_000);
    assert.equal(completed.accepted_rows, 50_000);
    assert.equal(completed.inserted_rows, 50_000);
    assert.equal(completed.rejected_rows, 0);
    assert.deepEqual(completed.attempts.map((attempt: { outcome: string }) => attempt.outcome), ["interrupted", "succeeded"]);
    const [[count]] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM observations WHERE source_file_id = ?", [completed.source_file_id],
    );
    assert.equal(count.total, 50_000);
    const [dirty] = await pool.execute<RowDataPacket[]>(`SELECT q.kind, q.clinical_date AS date
      FROM refresh_queue q JOIN source_patients s ON s.patient_source_id = ?
      WHERE (q.kind = 'patient' AND q.entity_id = CAST(s.patient_id AS CHAR))
        OR (q.kind = 'facility_day' AND q.entity_id = s.facility_id)
      ORDER BY q.kind`, [person]);
    assert.deepEqual(dirty, [{ kind: "facility_day", date: "2025-01-01" }, { kind: "patient", date: "2026-11-01" }]);

    const identical = {
      observation_id: firstObservationId, encounter_id: encounter, test_code: "HBA1C",
      value_numeric: 7.1, unit: "%", observed_at: "2025-01-01",
    };
    const json = await upload("observations", JSON.stringify([
      identical, identical,
      { ...identical, observation_id: `${source}-blank`, value_numeric: "", observed_at: "2025-08-01" },
      { ...identical, observation_id: `${source}-unit`, test_code: "CREAT", value_numeric: 1.2, unit: "mmHg", observed_at: "2025-08-01" },
      { ...identical, observation_id: `${source}-new` },
    ]), "json");
    assert.equal(json.status, 202);
    const { id } = await json.json();
    const jsonJob = await claimJob(pool);
    assert.ok(jsonJob);
    assert.equal(jsonJob.job_id, id);
    assert.equal(await processJob(pool, store, jsonJob), "succeeded");
    const final = await findJob(pool, id);
    assert.deepEqual([final?.inserted_rows, final?.skipped_rows, final?.rejected_rows], [1, 1, 3]);
    const [page, remaining] = await Promise.all([0, 3].map(async (after) => {
      const response = await fetch(`${api}/imports/${id}/errors?limit=2&after=${after}`, { headers: authorization });
      assert.equal(response.status, 200);
      return response.json();
    }));
    assert.equal(page.next_after, 3);
    assert.equal(remaining.next_after, null);
    assert.deepEqual([...page.items, ...remaining.items].map((record) => record.error_code), [
      "DUPLICATE_OBSERVATION_ID", "MISSING_NUMERIC_VALUE", "UNIT_NOT_ALLOWED_FOR_CODE",
    ]);

    const malformed = await upload("observations", '[{"observation_id":', "json");
    assert.equal(malformed.status, 202);
    const broken = await malformed.json();
    const brokenJob = await claimJob(pool);
    assert.ok(brokenJob);
    assert.equal(brokenJob.job_id, broken.id);
    assert.equal(await processJob(pool, store, brokenJob), "failed");
    const failure = await findJob(pool, broken.id);
    assert.equal(failure?.error_code, "INVALID_SOURCE_SYNTAX");
    assert.equal(failure?.attempt_count, 1);

    const fileRetry = await upload("observations", JSON.stringify([
      { ...identical, observation_id: `${source}-retry` },
    ]), "json");
    assert.equal(fileRetry.status, 202);
    const retry = await fileRetry.json();
    const retryJob = await claimJob(pool);
    assert.ok(retryJob);
    assert.equal(retryJob.job_id, retry.id);
    assert.equal(await processJob(pool, {
      ...store,
      open() { throw Object.assign(new Error("Simulated storage interruption"), { code: "EIO" }); },
    }, retryJob), "queued");
    const waitingForRetry = await findJob(pool, retry.id);
    assert.equal(waitingForRetry?.error_code, "EIO");
    assert.equal(waitingForRetry?.processed_rows, 0);
    await pool.execute("UPDATE import_jobs SET available_at = UTC_TIMESTAMP(6) WHERE job_id = ?", [retry.id]);
    const afterFailure = await claimJob(pool);
    assert.ok(afterFailure);
    assert.equal(afterFailure.job_id, retry.id);
    assert.equal(await processJob(pool, store, afterFailure), "succeeded");
    const recovered = await findJob(pool, retry.id);
    assert.equal(recovered?.inserted_rows, 1);
    assert.deepEqual(recovered?.attempts.map((attempt) => attempt.outcome), ["retry", "succeeded"]);
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    try {
      await removeOwnedFixtures(pool, source);
    } finally {
      await pool.end();
      await rm(directory, { recursive: true });
    }
  }
});
