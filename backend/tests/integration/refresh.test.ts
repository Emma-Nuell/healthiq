import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { analyticsRouter } from "../../src/analytics/router.ts";
import { accessControl } from "../../src/auth/access.ts";
import { signAccess } from "../../src/auth/credentials.ts";
import { loadEnvironment, readDatabaseConfig } from "../../src/config/env.ts";
import { createDatabasePool } from "../../src/db/mysql.ts";
import { transaction } from "../../src/db/transaction.ts";
import { createApp } from "../../src/http/app.ts";
import { monitoringRouter } from "../../src/monitoring/router.ts";
import { processRefresh } from "../../src/refresh/process.ts";
import { enqueueImportedRows } from "../../src/refresh/queue.ts";

test("refresh workers coalesce imports, handle backfill, and preserve acknowledged alerts", async (t) => {
  process.env.HEALTHIQ_ENV_FILE ??= ".env.test";
  const config = readDatabaseConfig(loadEnvironment());
  assert.match(config.database, /_test$/);
  const pool = createDatabasePool(config);
  const key = randomUUID();
  const facility = `RF-${key}`;
  const source = `RS-${key}`;
  const encounter = `RE-${key}`;
  const appointment = `RA-${key}`;
  const badKey = `bad-${key}`;
  const owned: { file?: number; patient?: number; account?: number } = {};
  const secret = randomBytes(32).toString("base64url");
  const access = accessControl(secret);
  const server = createServer(createApp({
    checkDatabase: async () => {}, analyticsApi: analyticsRouter(pool, access), monitoringApi: monitoringRouter(pool, access),
    logger: { info() {}, warn() {}, error(error) { t.diagnostic(JSON.stringify(error)); } },
  })).listen(0, "127.0.0.1");
  t.after(async () => {
    try {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await pool.execute(`DELETE FROM refresh_queue
        WHERE (kind = 'facility_day' AND entity_id = ?) OR (kind = 'patient' AND entity_id IN (?, ?))`,
      [facility, String(owned.patient), badKey]);
      if (owned.account) {
        await pool.execute(`DELETE q FROM refresh_queue q JOIN monitoring_rules r ON q.entity_id = CAST(r.rule_id AS CHAR)
          WHERE q.kind = 'rule' AND r.created_by = ?`, [owned.account]);
        await pool.execute(`DELETE a FROM monitoring_alerts a JOIN monitoring_rules r USING (rule_id)
          WHERE r.created_by = ?`, [owned.account]);
        await pool.execute("DELETE FROM monitoring_rules WHERE created_by = ?", [owned.account]);
        await pool.execute("DELETE FROM audit_events WHERE actor_account_id = ?", [owned.account]);
        await pool.execute("DELETE FROM auth_sessions WHERE account_id = ?", [owned.account]);
        await pool.execute("DELETE FROM accounts WHERE account_id = ?", [owned.account]);
      }
      if (owned.file) {
        for (const table of ["observations", "appointments", "encounters", "source_patients", "facilities", "source_files"]) {
          await pool.execute(`DELETE FROM ${table} WHERE source_file_id = ?`, [owned.file]);
        }
      }
      if (owned.patient) await pool.execute("DELETE FROM patients WHERE patient_id = ?", [owned.patient]);
    } finally { await pool.end(); }
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}/api`;

  async function insert(sql: string, parameters: (string | number | Buffer)[] = []) {
    const [result] = await pool.execute<ResultSetHeader>(sql, parameters);
    return result.insertId;
  }

  const account = await insert(`INSERT INTO accounts (email, password_hash, can_review, created_at)
    VALUES (?, 'fixture', TRUE, UTC_TIMESTAMP(6))`, [`refresh-${key}@example.invalid`]);
  owned.account = account;
  const sessionId = await insert(`INSERT INTO auth_sessions (account_id, expires_at)
    VALUES (?, DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 1 DAY))`, [account]);
  const reviewer = signAccess(secret, { accountId: account, sessionId, roles: ["viewer", "reviewer"] });
  const viewer = signAccess(secret, { accountId: account, sessionId, roles: ["viewer"] });

  async function request(path: string, status: number, token: string, method = "GET", body?: object) {
    const response = await fetch(root + path, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }

  const file = await insert("INSERT INTO source_files (original_filename, content_sha256) VALUES (?, ?)",
    [facility, createHash("sha256").update(key).digest()]);
  owned.file = file;
  const patient = await insert("INSERT INTO patients (merged_into_patient_id) VALUES (NULL)");
  owned.patient = patient;
  await pool.execute(`INSERT INTO facilities (facility_id, facility_name, region, facility_type, source_file_id)
    VALUES (?, 'Refresh fixture', 'Test', 'Clinic', ?)`, [facility, file]);
  await pool.execute(`INSERT INTO source_patients (patient_source_id, facility_id, local_patient_id, patient_id, source_file_id)
    VALUES (?, ?, ?, ?, ?)`, [source, facility, source, patient, file]);
  await pool.execute(`INSERT INTO encounters (encounter_id, patient_source_id, encounter_at, encounter_type, source_file_id)
    VALUES (?, ?, '2025-01-01', 'OUTPATIENT', ?)`, [encounter, source, file]);
  await pool.execute(`INSERT INTO appointments (appointment_id, patient_source_id, facility_id, scheduled_at, status, source_file_id)
    VALUES (?, ?, ?, '2025-01-07', 'MISSED', ?)`, [appointment, source, facility, file]);
  await transaction(pool, async (connection) => {
    await enqueueImportedRows(connection, "encounters", [encounter]);
    await enqueueImportedRows(connection, "appointments", [appointment]);
  });
  async function observations(entries: [string, string][]) {
    const ids = entries.map(([id]) => `RO-${key}-${id}`);
    await transaction(pool, async (connection) => {
      for (const [index, [, date]] of entries.entries()) {
        await connection.execute(`INSERT INTO observations
          (observation_id, encounter_id, test_code, value_numeric, unit, observed_at, received_at, source_file_id)
          VALUES (?, ?, 'HGB', 11, 'g/dL', ?, '2025-02-01', ?)`, [ids[index], encounter, date, file]);
      }
      await enqueueImportedRows(connection, "observations", ids);
      await enqueueImportedRows(connection, "observations", ids);
    });
    return ids;
  }
  const [first, last] = await observations([["first", "2025-01-01"], ["last", "2025-01-07"]]);
  const rule = { name: "Synthetic repeated HGB", testCode: "HGB", operator: ">=", threshold: 11, minimumMatches: 2, windowDays: 7 };
  await request("/monitoring/rules", 403, viewer, "POST", rule);
  const configured = await request("/monitoring/rules", 201, reviewer, "POST", rule);
  assert.equal(configured.simulationOnly, true);
  await pool.execute("UPDATE refresh_queue SET available_at = '1999-01-01' WHERE kind = 'rule' AND entity_id = ?",
    [String(configured.id)]);
  const [[backfill]] = await pool.execute<RowDataPacket[]>(
    "SELECT work_id AS id FROM refresh_queue WHERE kind = 'rule' AND entity_id = ?", [String(configured.id)]);
  assert.deepEqual(await processRefresh(pool), { id: backfill.id, status: "succeeded" });

  async function prioritizeOwnKeys() {
    const isOwned = "(kind = 'facility_day' AND entity_id = ?) OR (kind = 'patient' AND entity_id = ?)";
    await pool.execute(`UPDATE refresh_queue SET available_at = '2000-01-01' WHERE ${isOwned}`, [facility, String(patient)]);
    const [rows] = await pool.execute<(RowDataPacket & { id: number })[]>(
      `SELECT work_id AS id FROM refresh_queue WHERE ${isOwned} ORDER BY work_id`, [facility, String(patient)],
    );
    return rows.map(({ id }) => id);
  }
  async function drainOwnKeys() {
    const ids = await prioritizeOwnKeys();
    let published = 0;
    while (published < ids.length) {
      const result = await processRefresh(pool);
      assert.ok(result && ids.includes(result.id));
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      published++;
    }
  }
  const [held, next, remaining] = await prioritizeOwnKeys();
  assert.ok(held && next && remaining);
  const locked = await pool.getConnection();
  try {
    await locked.beginTransaction();
    await locked.execute("SELECT work_id FROM refresh_queue WHERE work_id = ? FOR UPDATE", [held]);
    assert.deepEqual(await processRefresh(pool), { id: next, status: "succeeded" });
  } finally { await locked.rollback(); locked.release(); }
  await drainOwnKeys();

  const alertPath = `/alerts?patientId=${patient}`;
  const initial = await request(alertPath, 200, viewer);
  assert.equal(initial.items.length, 1);
  const [alert] = initial.items;
  assert.equal(alert.triggerDate, "2025-01-07");
  assert.deepEqual(alert.evidence.map(({ observationId }: { observationId: string }) => observationId), [first, last]);
  await request(`/alerts/${alert.id}`, 403, viewer, "PATCH", { status: "acknowledged" });
  await request(`/alerts/${alert.id}`, 200, reviewer, "PATCH", { status: "acknowledged" });
  await request(`/alerts/${alert.id}`, 200, reviewer, "PATCH", { status: "acknowledged" });

  await observations([["late", "2025-01-02"]]);
  await drainOwnKeys();
  const after = await request(alertPath, 200, viewer);
  assert.equal(after.items.length, 2);
  assert.equal(after.items[0].status, "acknowledged");
  assert.equal(after.items[0].id, alert.id);
  assert.deepEqual(after.items[0].evidence, alert.evidence);
  assert.equal(after.items[1].triggerDate, "2025-01-02");
  const [[audit]] = await pool.execute<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM audit_events
    WHERE actor_account_id = ? AND event_type = 'monitoring_alert_acknowledged'`, [account]);
  assert.equal(audit.total, 1);

  const window = `facilityId=${facility}&start=2025-01-01&end=2025-01-07`;
  const [full] = await pool.execute<RowDataPacket[]>(`SELECT date,
    CAST(SUM(encounters) AS UNSIGNED) AS encounters, CAST(SUM(observations) AS UNSIGNED) AS observations,
    CAST(SUM(appointments) AS UNSIGNED) AS appointments, CAST(SUM(missedAppointments) AS UNSIGNED) AS missedAppointments
    FROM (
      SELECT e.encounter_at AS date, 1 AS encounters, 0 AS observations, 0 AS appointments, 0 AS missedAppointments
      FROM encounters e JOIN source_patients s USING (patient_source_id) WHERE s.facility_id = ?
      UNION ALL
      SELECT o.observed_at, 0, 1, 0, 0 FROM observations o JOIN encounters e USING (encounter_id)
      JOIN source_patients s USING (patient_source_id) WHERE s.facility_id = ?
      UNION ALL
      SELECT scheduled_at, 0, 0, 1, status = 'MISSED' FROM appointments WHERE facility_id = ?
    ) AS events GROUP BY date ORDER BY date`, [facility, facility, facility]);
  const trends = await request(`/analytics/trends?${window}`, 200, viewer);
  assert.deepEqual(trends.items.map(({ date, encounters, observations, appointments, missedAppointments }: RowDataPacket) =>
    ({ date, encounters, observations, appointments, missedAppointments })), full);
  const { items: [summary] } = await request(`/analytics/facilities?${window}`, 200, viewer);
  assert.deepEqual([summary.observations, summary.encounters, summary.appointments, summary.missedAppointments,
    summary.reportingDays, summary.daysInWindow], [3, 1, 1, 1, 3, 7]);

  const bad = await insert(`INSERT INTO refresh_queue (kind, entity_id, clinical_date, available_at)
    VALUES ('patient', ?, '2026-11-01', '1999-01-01')`, [badKey]);
  const retry = await processRefresh(pool);
  assert.equal(retry?.id, bad);
  assert.equal(retry?.status, "retry");
  const [[delayed]] = await pool.execute<RowDataPacket[]>(`SELECT attempts, available_at > UTC_TIMESTAMP(6) AS retryScheduled
    FROM refresh_queue WHERE work_id = ?`, [bad]);
  assert.deepEqual(delayed, { attempts: 1, retryScheduled: 1 });
  await pool.execute("UPDATE refresh_queue SET attempts = 4, available_at = '1999-01-01' WHERE work_id = ?", [bad]);
  assert.equal((await processRefresh(pool))?.status, "failed");
  assert.ok((await request("/analytics/refresh-status", 200, viewer)).failed >= 1);
});
