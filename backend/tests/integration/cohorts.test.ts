import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import type { ResultSetHeader } from "mysql2/promise";
import { accessControl } from "../../src/auth/access.ts";
import { signAccess } from "../../src/auth/credentials.ts";
import { cohortRouter } from "../../src/cohorts/router.ts";
import { loadEnvironment, readDatabaseConfig } from "../../src/config/env.ts";
import { createDatabasePool } from "../../src/db/mysql.ts";
import { createApp } from "../../src/http/app.ts";
import { patientRouter } from "../../src/patients/router.ts";

type LabFixture = {
  case_id: "LAB-001" | "LAB-002";
  observations: { id: string; observed_at: string; value: number }[];
};

type MedicationFixture = {
  case_id: "MED-001";
  medication_code: string;
  intervals: { start: string; days_supply: number }[];
  window_start: string;
  window_end: string;
  expected_unique_covered_days: number;
};

test("cohort and coverage APIs use live data with stable cohort snapshots", async (t) => {
  process.env.HEALTHIQ_ENV_FILE ??= ".env.test";
  const config = readDatabaseConfig(loadEnvironment());
  assert.match(config.database, /_test$/);
  const pool = createDatabasePool(config);
  const key = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  const accounts: number[] = [];
  const patients: number[] = [];
  const fixture: { sourceFileId?: number } = {};
  const access = accessControl(secret);

  const server = createServer(createApp({
    checkDatabase: async () => {},
    cohortApi: cohortRouter(pool, access),
    patientApi: patientRouter(pool, access),
    logger: { info() {}, warn() {}, error(error) { t.diagnostic(JSON.stringify(error)); } },
  })).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}/api`;

  t.after(async () => {
    try {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      for (const account of accounts) {
        await pool.execute(`DELETE r FROM cohort_results r JOIN cohort_runs c USING (run_id)
          JOIN cohort_definitions d USING (definition_id) WHERE d.owner_account_id = ?`, [account]);
        await pool.execute(`DELETE c FROM cohort_runs c JOIN cohort_definitions d USING (definition_id)
          WHERE d.owner_account_id = ?`, [account]);
        await pool.execute("DELETE FROM cohort_definitions WHERE owner_account_id = ?", [account]);
        await pool.execute("DELETE FROM audit_events WHERE actor_account_id = ?", [account]);
        await pool.execute("DELETE FROM auth_sessions WHERE account_id = ?", [account]);
        await pool.execute("DELETE FROM accounts WHERE account_id = ?", [account]);
      }
      const fileId = fixture.sourceFileId;
      if (fileId !== undefined) {
        await pool.execute("DELETE FROM medication_dispenses WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM appointments WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM observations WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM encounters WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM source_patients WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM facilities WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM source_files WHERE source_file_id = ?", [fileId]);
      }
      for (const patient of patients.reverse()) {
        await pool.execute("DELETE FROM refresh_queue WHERE kind = 'patient' AND entity_id = ?", [String(patient)]);
        await pool.execute("DELETE FROM patients WHERE patient_id = ?", [patient]);
      }
    } finally {
      await pool.end();
    }
  });

  async function insert(sql: string, parameters: (string | number | Buffer)[] = []) {
    const [result] = await pool.execute<ResultSetHeader>(sql, parameters);
    return result.insertId;
  }

  async function viewer(label: string) {
    const accountId = await insert(`INSERT INTO accounts (email, password_hash, created_at)
      VALUES (?, 'fixture', UTC_TIMESTAMP(6))`, [`${label}-${key}@example.invalid`]);
    accounts.push(accountId);
    const sessionId = await insert(`INSERT INTO auth_sessions (account_id, expires_at)
      VALUES (?, DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 1 DAY))`, [accountId]);
    return { sessionId, token: signAccess(secret, { accountId, sessionId, roles: ["viewer"] }) };
  }

  async function request(path: string, status: number, token?: string, body?: object) {
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (body) headers.set("Content-Type", "application/json");
    const url = path.startsWith("/patients/") ? root + path : root + "/cohorts" + path;
    const response = await fetch(url, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) });
    assert.equal(response.status, status, `${path} ${response.status === status ? "" : await response.text()}`);
    return response;
  }

  const owner = await viewer("owner");
  const other = await viewer("other");
  const data = JSON.parse(await readFile(new URL("../../../tests/public_acceptance_cases.json", import.meta.url), "utf8")) as {
    test_cases: (LabFixture | MedicationFixture)[];
  };
  const latestFixture = data.test_cases.find((item) => item.case_id === "LAB-001");
  const tiedFixture = data.test_cases.find((item) => item.case_id === "LAB-002");
  assert.ok(latestFixture && latestFixture.case_id === "LAB-001" && tiedFixture && tiedFixture.case_id === "LAB-002");

  const sourceFileId = await insert("INSERT INTO source_files (original_filename, content_sha256) VALUES (?, ?)",
    [`cohort-${key}`, createHash("sha256").update(key).digest()]);
  fixture.sourceFileId = sourceFileId;
  const facilities = [`CF1-${key}`, `CF2-${key}`];
  for (const facility of facilities) {
    await pool.execute(`INSERT INTO facilities (facility_id, facility_name, region, facility_type, source_file_id)
      VALUES (?, 'Cohort fixture', 'Test', 'Clinic', ?)`, [facility, sourceFileId]);
  }
  async function patient() {
    const id = await insert("INSERT INTO patients (merged_into_patient_id) VALUES (NULL)");
    patients.push(id);
    return id;
  }
  async function source(patientId: number, label: string, facility: string, firstName: string) {
    const sourceId = `CS-${key}-${label}`;
    const encounterId = `CE-${key}-${label}`;
    await pool.execute(`INSERT INTO source_patients (patient_source_id, facility_id, local_patient_id, patient_id,
      first_name, date_of_birth, source_file_id) VALUES (?, ?, ?, ?, ?, '1990-01-01', ?)`,
    [sourceId, facility, sourceId, patientId, firstName, sourceFileId]);
    await pool.execute(`INSERT INTO encounters (encounter_id, patient_source_id, encounter_at, encounter_type, source_file_id)
      VALUES (?, ?, '2025-01-01', 'OUTPATIENT', ?)`, [encounterId, sourceId, sourceFileId]);
    return { sourceId, encounterId };
  }

  const firstId = await patient();
  const secondId = await patient();
  const first = await source(firstId, "a", facilities[0], 'Ada, "A"');
  const linked = await source(firstId, "b", facilities[1], "Ada alias");
  const second = await source(secondId, "c", facilities[0], "+Bisi");
  async function observation(id: string, encounterId: string, code: string, unit: string, date: string, value: number,
    received = date) {
    await pool.execute(`INSERT INTO observations (observation_id, encounter_id, test_code, unit, observed_at,
      value_numeric, received_at, source_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [`CO-${key}-${id}`, encounterId, code, unit, date, value, received, sourceFileId]);
  }
  for (const [index, row] of latestFixture.observations.entries()) {
    await observation(row.id, index === 0 ? linked.encounterId : first.encounterId,
      "HBA1C", "%", row.observed_at, row.value, `2025-04-0${index + 1}`);
  }
  for (const row of tiedFixture.observations) {
    await observation(row.id, second.encounterId, "HBA1C", "%", row.observed_at, row.value);
  }
  await observation("creat", first.encounterId, "CREAT", "mg/dL", "2025-03-20", 1.2);
  await observation("hgb", second.encounterId, "HGB", "g/dL", "2025-03-20", 11);
  await assert.rejects(observation("rejected", first.encounterId, "HBA1C", "mg/dL", "2025-03-21", 99),
    { code: "ER_CHECK_CONSTRAINT_VIOLATED" });

  const latestLab = {
    kind: "latestLab", testCode: "HBA1C", operator: ">=", value: 7.5,
    window: { start: "2025-01-01", end: "2025-03-31" },
  };
  const create = { name: "Public lab cases", expression: latestLab };
  await request("/execute", 401, undefined, create);
  await request("/execute", 400, owner.token, { expression: { ...latestLab, operator: "IN" } });
  await request("/execute", 400, owner.token, { expression: { ...latestLab, window: { start: "2025-02-30", end: "2025-03-31" } } });
  const response = await request("/execute", 201, owner.token, create);
  const run = await response.json();
  assert.equal(run.count, 2);
  assert.equal(response.headers.get("location"), `/api/cohorts/${run.id}/results`);
  const path = `/${run.id}`;
  const definitionPath = `/definitions/${run.definitionId}`;
  const definition = await (await request(definitionPath, 200, owner.token)).json();
  assert.deepEqual(definition.expression, latestLab);
  await request(path + "/results", 404, other.token);
  await request(path + "/export", 404, other.token);
  await request(definitionPath, 404, other.token);
  await request("/execute", 404, other.token, { definitionId: run.definitionId });

  const page = await (await request(path + "/results?limit=1", 200, owner.token)).json();
  assert.equal(page.items[0].patientId, firstId);
  assert.equal(page.nextCursor, firstId);
  const next = await (await request(path + `/results?limit=1&after=${page.nextCursor}`, 200, owner.token)).json();
  assert.equal(next.items[0].patientId, secondId);
  assert.equal(next.nextCursor, null);
  const expectedCsv = 'patient_id,first_name,last_name,date_of_birth\r\n' +
    `${firstId},"Ada, ""A""",,1990-01-01\r\n${secondId},'+Bisi,,1990-01-01\r\n`;
  assert.equal(await (await request(path + "/export", 200, owner.token)).text(), expectedCsv);

  const nested = { kind: "group", operator: "AND", rules: [
    { ...latestLab, value: 8 },
    { kind: "group", operator: "OR", rules: [
      { kind: "latestLab", testCode: "CREAT", operator: "<", value: 1.3 },
      { kind: "latestLab", testCode: "HGB", operator: ">=", value: 10 },
    ] },
  ] };
  const grouped = await (await request("/execute", 201, owner.token, { expression: nested })).json();
  const groupedPage = await (await request(`/${grouped.id}/results`, 200, owner.token)).json();
  assert.deepEqual(groupedPage.items.map((item: { patientId: number }) => item.patientId), [firstId]);
  const january = await (await request("/execute", 201, owner.token, {
    expression: { ...latestLab, operator: "<", value: 8, window: { start: "2025-01-10", end: "2025-01-10" } },
  })).json();
  assert.equal(january.count, 1);
  const missing = await (await request("/execute", 201, owner.token, {
    expression: { ...latestLab, testCode: "SYS_BP", value: 0 },
  })).json();
  assert.equal(missing.count, 0);

  await observation("newest", linked.encounterId, "HBA1C", "%", "2025-03-31", 6.8);
  await pool.execute("UPDATE source_patients SET first_name = 'Updated' WHERE patient_source_id = ?", [first.sourceId]);
  assert.equal(await (await request(path + "/export", 200, owner.token)).text(), expectedCsv);
  const oldPage = await (await request(path + "/results", 200, owner.token)).json();
  assert.equal(oldPage.count, 2);
  assert.equal(oldPage.items[0].firstName, 'Ada, "A"');
  const rerun = await (await request("/execute", 201, owner.token, { definitionId: run.definitionId })).json();
  assert.notEqual(rerun.id, run.id);
  assert.equal(rerun.definitionId, run.definitionId);
  assert.equal(rerun.count, 1);
  const freshPage = await (await request(`/${rerun.id}/results`, 200, owner.token)).json();
  assert.equal(freshPage.items[0].patientId, secondId);

  await t.test("demographics, missed appointments, and visit history use the reference date", async () => {
    const withoutHistory = await patient();
    const fixtureIds = [firstId, secondId, withoutHistory];
    await pool.execute(`UPDATE source_patients SET date_of_birth = '2008-11-01', sex = 'F'
      WHERE patient_source_id = ?`, [first.sourceId]);
    await pool.execute(`UPDATE source_patients SET date_of_birth = '2010-01-01', sex = 'M'
      WHERE patient_source_id = ?`, [linked.sourceId]);
    await pool.execute(`UPDATE source_patients SET date_of_birth = '2008-11-02', sex = 'F'
      WHERE patient_source_id = ?`, [second.sourceId]);
    await pool.execute("UPDATE encounters SET encounter_at = '2026-07-04' WHERE encounter_id = ?", [linked.encounterId]);
    await pool.execute("UPDATE encounters SET encounter_at = '2026-07-03' WHERE encounter_id = ?", [second.encounterId]);
    await pool.execute(`INSERT INTO encounters (encounter_id, patient_source_id, encounter_at, encounter_type, source_file_id)
      VALUES (?, ?, '2026-11-02', 'OUTPATIENT', ?)`, [`CE-${key}-future`, second.sourceId, sourceFileId]);
    const appointments = [
      ["on-reference", linked.sourceId, facilities[1], "2026-11-01", "MISSED"],
      ["after-reference", second.sourceId, facilities[0], "2026-11-02", "MISSED"],
      ["cancelled", second.sourceId, facilities[0], "2026-11-01", "CANCELLED"],
    ];
    for (const [label, source, facility, date, status] of appointments) {
      await pool.execute(`INSERT INTO appointments (appointment_id, patient_source_id, facility_id, scheduled_at, status, source_file_id)
        VALUES (?, ?, ?, ?, ?, ?)`, [`CA-${key}-${label}`, source, facility, date, status, sourceFileId]);
    }

    async function select(expression: object) {
      const execution = await (await request("/execute", 201, owner.token, { expression })).json();
      const result = await (await request(`/${execution.id}/results?limit=100`, 200, owner.token)).json();
      return result.items.map((item: { patientId: number }) => item.patientId)
        .filter((id: number) => fixtureIds.includes(id));
    }
    const noVisit = { kind: "noVisitWithin", days: 120 };
    const missed = { kind: "missedAppointment", window: { start: "2026-11-01", end: "2026-11-02" } };
    assert.deepEqual(await select(noVisit), [secondId, withoutHistory]);
    assert.deepEqual(await select({ kind: "missedAppointment" }), [firstId]);
    assert.deepEqual(await select(missed), [firstId]);
    assert.deepEqual(await select({ kind: "dateOfBirth", operator: "=", value: "2008-11-01" }), [firstId]);
    assert.deepEqual(await select({ kind: "group", operator: "AND", rules: [
      { kind: "age", operator: ">=", value: 18 },
      { kind: "sex", operator: "=", value: "F" },
      { kind: "group", operator: "OR", rules: [missed, noVisit] },
    ] }), [firstId]);
    assert.deepEqual(await select({ kind: "sex", operator: "=", value: "M" }), []);
    await request("/execute", 400, owner.token, { expression: { kind: "noVisitWithin", days: 0.5 } });
  });

  await t.test("MED-001 uses linked facilities and an inclusive medication window", async () => {
    const med = data.test_cases.find((item) => item.case_id === "MED-001");
    assert.ok(med && med.case_id === "MED-001");
    const earlierId = await insert("INSERT INTO patients (merged_into_patient_id) VALUES (?)", [firstId]);
    patients.push(earlierId);
    const sourceIds = [first.sourceId, linked.sourceId];
    for (const [index, row] of med.intervals.entries()) {
      await pool.execute(`INSERT INTO medication_dispenses
        (dispense_id, patient_source_id, facility_id, medication_code, dispense_date, days_supply, source_file_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [`CM-${key}-${index}`, sourceIds[index], facilities[index], med.medication_code,
        row.start, row.days_supply, sourceFileId]);
    }
    await pool.execute(`INSERT INTO medication_dispenses
      (dispense_id, patient_source_id, facility_id, medication_code, dispense_date, days_supply, source_file_id)
      VALUES (?, ?, ?, 'SYN_MED_B', '2025-01-01', 59, ?)`, [`CM-${key}-other`, first.sourceId, facilities[0], sourceFileId]);

    const coveragePath = (id: number, start = med.window_start, end = med.window_end, code = med.medication_code) =>
      `/patients/${id}/medication-coverage?medicationCode=${code}&start=${start}&end=${end}`;
    await request(coveragePath(earlierId), 401);
    const coverage = await (await request(coveragePath(earlierId), 200, owner.token)).json();
    assert.deepEqual(coverage, {
      patientId: firstId, medicationCode: med.medication_code,
      window: { start: med.window_start, end: med.window_end }, coveredDays: med.expected_unique_covered_days,
    });
    const clipped = await (await request(coveragePath(firstId, "2025-01-25", "2025-02-05"), 200, owner.token)).json();
    assert.equal(clipped.coveredDays, 12);
    const empty = await (await request(coveragePath(secondId), 200, owner.token)).json();
    assert.equal(empty.coveredDays, 0);
    await request(coveragePath(9_007_199_254_740_991), 404, owner.token);
    await request(coveragePath(firstId, "2025-02-29"), 400, owner.token);
    await request(coveragePath(firstId, "2025-02-10", "2025-01-01"), 400, owner.token);
    await request(coveragePath(firstId, med.window_start, med.window_end, "UNKNOWN"), 400, owner.token);
  });

  await pool.execute("UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(6) WHERE session_id = ?", [owner.sessionId]);
  await request("/execute", 403, owner.token, { definitionId: run.definitionId });
});
