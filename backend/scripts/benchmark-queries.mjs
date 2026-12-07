import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseEnv, promisify } from "node:util";
import { hashPassword } from "../src/auth/credentials.ts";
import { compileCohortExpression } from "../src/cohorts/compile-expression.ts";
import { readDatabaseConfig } from "../src/config/env.ts";
import { createDatabasePool } from "../src/db/mysql.ts";
import { refreshStatus } from "../src/refresh/queue.ts";

const exec = promisify(execFile);
const files = ["facilities", "source_patients", "encounters", "observations", "medication_dispenses", "appointments"];
const warmups = 5;
const requests = 60;
const concurrency = 4;

function summarize(times) {
  const ordered = times.toSorted((a, b) => a - b);
  const percentile = (p) => ordered[Math.ceil(ordered.length * p) - 1];
  return { requests: ordered.length, p50Ms: percentile(.5), p95Ms: percentile(.95), minMs: ordered[0], maxMs: ordered.at(-1) };
}

async function benchmark(get, path) {
  for (let repeat = 0; repeat < warmups; repeat++) await get(path);
  const lanes = await Promise.all(Array.from({ length: concurrency }, async (_, lane) => {
    const times = [];
    for (let call = lane; call < requests; call += concurrency) {
      const start = performance.now();
      await get(path);
      times.push(performance.now() - start);
    }
    return times;
  }));
  return { path, ...summarize(lanes.flat()) };
}

async function sampleProcessMemory(ports) {
  const { stdout } = await exec("netstat.exe", ["-ano", "-p", "tcp"], { windowsHide: true });
  const listening = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*TCP\s+127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
    if (match) listening.set(Number(match[1]), Number(match[2]));
  }
  const ids = ports.map((port) => listening.get(Number(port)));
  if (!ids.every((id) => Number.isSafeInteger(id) && id > 0)) return null;
  const result = await exec("powershell.exe", ["-NoProfile", "-Command",
    "Get-Process -Id " + ids.join(",") + " | Select-Object Id,ProcessName,PeakWorkingSet64 | ConvertTo-Json -Compress"],
  { windowsHide: true });
  const values = JSON.parse(result.stdout);
  return Object.fromEntries(ids.map((id, index) => {
    const process = values.find((item) => item.Id === id);
    return [index === 0 ? "apiPeakMiB" : "mysqlPeakMiB", process.PeakWorkingSet64 / 1024 ** 2];
  }));
}

async function main() {
  const [directory, option] = process.argv.slice(2);
  assert.ok(directory && (!option || option === "--candidate-index"));
  const run = await realpath(directory);
  assert.equal(dirname(run), await realpath("../.local"));
  assert.match(run, /m8-benchmark-[^\\/]+$/);
  const credentials = parseEnv(await readFile(join(run, "benchmark.env"), "utf8"));
  const config = readDatabaseConfig(credentials);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.database, "healthiq_benchmark");
  assert.notEqual(config.port, 3306);
  const starting = JSON.parse(await readFile(join(run, "import-results.json"), "utf8"));
  assert.ok(starting.importFinishedAt);

  const pool = createDatabasePool(config);
  const report = { warmups, requests, concurrency, measurements: [], plans: [] };
  const persist = () => writeFile(join(run, "query-results.json"), JSON.stringify(report, null, 2) + "\n");
  try {
    report.memoryAfterImport = await sampleProcessMemory([credentials.PORT, credentials.DB_PORT]).catch(() => null);

    const email = "benchmark-" + randomUUID() + "@example.invalid";
    const password = randomBytes(24).toString("hex");
    await pool.execute("INSERT INTO accounts (email,password_hash,created_at) VALUES (?,?,UTC_TIMESTAMP(6))",
      [email, await hashPassword(password)]);
    const endpoint = "http://127.0.0.1:" + credentials.PORT + "/api";
    const login = await fetch(endpoint + "/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    const { accessToken } = await login.json();
    async function request(path, body) {
      const response = await fetch(endpoint + path, {
        method: body ? "POST" : "GET",
        headers: { Authorization: "Bearer " + accessToken, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(240_000),
      });
      assert.ok(response.ok, path + " returned " + response.status);
      return response.json();
    }

    const patientSearch = "/patients?facilityId=F001&limit=50";
    const first = await request(patientSearch);
    assert.equal(first.items.length, 50);
    const patientId = first.items[0].patientId;
    const timeline = "/patients/" + patientId + "/timeline?limit=50";
    assert.ok((await request(timeline)).items.length > 0);
    for (const path of [patientSearch, timeline]) {
      const measurement = await benchmark(request, path);
      report.measurements.push(measurement);
      console.info(JSON.stringify(measurement));
      await persist();
    }
    const expression = { kind: "group", operator: "AND", rules: [
      { kind: "age", operator: ">=", value: 18 },
      { kind: "latestLab", testCode: "HBA1C", operator: ">=", value: 8,
        window: { start: "2025-01-01", end: "2025-01-31" } },
    ] };
    const started = performance.now();
    const cohort = await request("/cohorts/execute", { name: "Benchmark January 2025", expression });
    report.cohortExecution = { milliseconds: performance.now() - started, count: cohort.count, expression };
    const results = await benchmark(request, "/cohorts/" + cohort.id + "/results?limit=50");
    report.measurements.push(results);
    console.info(JSON.stringify({ cohort: report.cohortExecution, results }));
    await persist();

    async function explain(name, sql, parameters) {
      const start = performance.now();
      const [plan] = await pool.execute("EXPLAIN ANALYZE " + sql, parameters);
      const milliseconds = performance.now() - start;
      const file = name + ".txt";
      await writeFile(join(run, file), sql + "\nParameters " + JSON.stringify(parameters) + "\n\n" +
        plan.map((row) => Object.values(row)[0]).join("\n") + "\n");
      report.plans.push({ name, file, milliseconds, root: String(Object.values(plan[0])[0]).split("\n")[0] });
      console.info(JSON.stringify(report.plans.at(-1)));
      await persist();
    }

    await explain("patients-facility", `SELECT p.patient_id FROM patients p
      WHERE p.merged_into_patient_id IS NULL AND p.patient_id > ?
        AND EXISTS (SELECT 1 FROM source_patients s WHERE s.patient_id = p.patient_id AND s.facility_id = ?)
      ORDER BY p.patient_id LIMIT 51`, [0, "F001"]);
    const timelineQuery = (indexHint = "") => `SELECT o.observation_id, o.observed_at, o.value_numeric
      FROM source_patients s JOIN encounters e USING (patient_source_id)
      JOIN observations o ${indexHint} USING (encounter_id)
      WHERE s.patient_id = ? ORDER BY o.observed_at DESC, o.observation_id DESC LIMIT 50`;
    await explain("timeline-observations", timelineQuery(), [patientId]);
    await explain("timeline-observations-ignore-index", timelineQuery("IGNORE INDEX (ix_observations_encounter_date)"), [patientId]);

    const compiled = compileCohortExpression(expression);
    const cohortQuery = `SELECT p.patient_id, display.first_name, display.last_name, display.date_of_birth
      FROM patients p LEFT JOIN source_patients display ON display.patient_source_id = (
        SELECT s.patient_source_id FROM source_patients s WHERE s.patient_id = p.patient_id
        ORDER BY s.patient_source_id LIMIT 1
      )
      WHERE p.merged_into_patient_id IS NULL AND ${compiled.sql}`;
    await explain("cohort-selection", cohortQuery, compiled.parameters);
    if (option === "--candidate-index") {
      const indexStart = performance.now();
      await pool.query("CREATE INDEX ix_benchmark_observations_encounter_code_date ON observations " +
        "(encounter_id, test_code, observed_at, observation_id)");
      report.candidateIndexBuildMs = performance.now() - indexStart;
      await explain("cohort-selection-candidate-index", cohortQuery, compiled.parameters);
    }

    report.databaseCounts = {};
    for (const entity of files) {
      const [[total]] = await pool.query("SELECT COUNT(*) AS count FROM " + entity);
      assert.equal(total.count, starting.imports.find((item) => item.entity === entity).inserted);
      report.databaseCounts[entity] = total.count;
    }
    const [rejects] = await pool.query("SELECT error_code AS code, COUNT(*) AS count FROM import_errors GROUP BY error_code ORDER BY error_code");
    report.rejectedByCode = rejects;
    assert.equal(rejects.reduce((total, reason) => total + reason.count, 0),
      starting.imports.reduce((total, item) => total + item.rejected, 0));
    report.refreshQueue = await refreshStatus(pool);
    report.finishedAt = new Date().toISOString();
    await persist();
    console.info(JSON.stringify({ finished: true, databaseCounts: report.databaseCounts, refreshQueue: report.refreshQueue }));
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Query benchmark failed:", error.code ?? error.message);
  process.exitCode = 1;
});
