import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { loadEnvironment, readDatabaseConfig } from "../../src/config/env.ts";
import { checkDatabase, createDatabasePool } from "../../src/db/mysql.ts";

function integrationDatabaseConfig() {
  process.env.HEALTHIQ_ENV_FILE ??= ".env.test";
  const config = readDatabaseConfig(loadEnvironment());
  assert.match(config.database, /_test$/, "Integration tests require a dedicated _test database");
  return config;
}

test("the isolated MySQL 8 test database has the current migrations and checksums", async (t) => {
  const config = integrationDatabaseConfig();
  const pool = createDatabasePool(config);
  t.after(() => pool.end());

  await checkDatabase(pool);
  const [server] = await pool.query<(RowDataPacket & { version: string; schema_name: string })[]>(
    "SELECT VERSION() AS version, DATABASE() AS schema_name",
  );
  assert.match(server[0].version, /^8\./);
  assert.equal(server[0].schema_name, config.database);

  const directory = new URL("../../migrations/", import.meta.url);
  const filenames = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();
  const [rows] = await pool.query<(RowDataPacket & { filename: string; checksum: string; applied_at: string | null })[]>(
    "SELECT filename, checksum, applied_at FROM schema_migrations ORDER BY version",
  );
  assert.deepEqual(rows.map((row) => row.filename), filenames);
  for (const row of rows) {
    const migration = await readFile(new URL(row.filename, directory), "utf8");
    const checksum = createHash("sha256").update(migration.replace(/\r\n/g, "\n")).digest("hex");
    assert.equal(row.checksum, checksum, row.filename);
    assert.ok(row.applied_at, row.filename);
  }
});

test("the clinical schema preserves source attribution and enforces its constraints", async (t) => {
  const pool = createDatabasePool(integrationDatabaseConfig());
  t.after(() => pool.end());
  const connection = await pool.getConnection();
  const suffix = randomUUID();
  const filename = `clinical-${suffix}.json`;
  const checksum = createHash("sha256").update(filename).digest();
  const facilityA = `FA-${suffix}`;
  const facilityB = `FB-${suffix}`;
  const sourceA = `SA-${suffix}`;
  const sourceB = `SB-${suffix}`;
  const encounterId = `E-${suffix}`;
  const latestObservationId = `O-${suffix}-9`;

  try {
    await connection.beginTransaction();
    const [file] = await connection.execute<ResultSetHeader>(
      "INSERT INTO source_files (original_filename, content_sha256) VALUES (?, ?)",
      [filename, checksum],
    );
    const sourceFileId = file.insertId;
    const insertFacility = `
      INSERT INTO facilities (facility_id, facility_name, region, facility_type, source_file_id)
      VALUES (?, ?, 'Test region', 'Clinic', ?)
    `;
    await connection.execute(insertFacility, [facilityA, "Test Facility A", sourceFileId]);
    await connection.execute(insertFacility, [facilityB, "Test Facility B", sourceFileId]);

    // Represent a confirmed review outcome without performing a merge.
    const [patient] = await connection.execute<ResultSetHeader>(
      "INSERT INTO patients (merged_into_patient_id) VALUES (NULL)",
    );
    const [previousPatient] = await connection.execute<ResultSetHeader>(
      "INSERT INTO patients (merged_into_patient_id) VALUES (?)",
      [patient.insertId],
    );
    const insertSourcePatient = `
      INSERT INTO source_patients
        (patient_source_id, facility_id, local_patient_id, patient_id, phone_token, source_file_id)
      VALUES (?, ?, '123', ?, '', ?)
    `;
    await connection.execute(insertSourcePatient, [sourceA, facilityA, patient.insertId, sourceFileId]);
    await connection.execute(insertSourcePatient, [sourceB, facilityB, patient.insertId, sourceFileId]);

    await t.test("HealthIQ IDs resolve to one patient while facility local IDs are scoped", async () => {
      await assert.rejects(
        connection.execute(insertSourcePatient, [`SD-${suffix}`, facilityA, patient.insertId, sourceFileId]),
        { code: "ER_DUP_ENTRY" },
      );
      const [rows] = await connection.execute<(RowDataPacket & {
        active_patient_id: number;
        source_count: number;
        blank_contacts: number;
      })[]>(`
        SELECT COALESCE(p.merged_into_patient_id, p.patient_id) AS active_patient_id,
               COUNT(s.patient_source_id) AS source_count,
               COUNT(CASE WHEN s.phone_token = '' THEN 1 END) AS blank_contacts
        FROM patients AS p
        JOIN source_patients AS s
          ON s.patient_id = COALESCE(p.merged_into_patient_id, p.patient_id)
        WHERE p.patient_id IN (?, ?)
        GROUP BY p.patient_id, p.merged_into_patient_id
        ORDER BY p.patient_id
      `, [patient.insertId, previousPatient.insertId]);
      const result = { active_patient_id: patient.insertId, source_count: 2, blank_contacts: 2 };
      assert.deepEqual(rows, [result, result]);
    });

    await connection.execute(`
      INSERT INTO encounters (encounter_id, patient_source_id, encounter_at, encounter_type, source_file_id)
      VALUES (?, ?, '2025-01-10', 'OUTPATIENT', ?)
    `, [encounterId, sourceB, sourceFileId]);
    const insertObservation = `
      INSERT INTO observations
        (observation_id, encounter_id, test_code, value_numeric, unit, observed_at, received_at,
         source_file_id, source_record_ordinal)
      VALUES (?, ?, 'CREAT', ?, ?, ?, ?, ?, ?)
    `;

    await t.test("observations enforce relationships, compare exact units, and retain provenance", async () => {
      await assert.rejects(connection.execute(insertObservation, [
        `OR-${suffix}`, `unknown-${suffix}`, 1.2, "mg/dL", "2025-03-20", "2025-03-20", sourceFileId, 3,
      ]), { code: "ER_NO_REFERENCED_ROW_2" });
      for (const unit of ["mg/dl", "mg/dL "]) {
        await assert.rejects(connection.execute(insertObservation, [
          `OU-${suffix}`, encounterId, 1.2, unit, "2025-03-20", "2025-03-20", sourceFileId, 3,
        ]), { code: "ER_CHECK_CONSTRAINT_VIOLATED" });
      }
      await connection.execute(insertObservation, [
        latestObservationId, encounterId, 1.2, "mg/dL", "2025-03-20", "2025-03-20", sourceFileId, 3,
      ]);
      await connection.execute(insertObservation, [
        `O-${suffix}-1`, encounterId, 1.1, "mg/dL", "2025-03-20", "2025-03-22", sourceFileId, 4,
      ]);
      await connection.execute(insertObservation, [
        `O-${suffix}-z`, encounterId, 1.0, "mg/dL", "2025-01-10", "2025-04-10", sourceFileId, 5,
      ]);
      const [rows] = await connection.execute<RowDataPacket[]>(`
        SELECT o.observation_id, o.observed_at, o.received_at, o.source_record_ordinal,
               f.facility_id, s.patient_source_id, s.patient_id,
               sf.original_filename, LOWER(HEX(sf.content_sha256)) AS checksum
        FROM observations AS o
        JOIN encounters AS e ON e.encounter_id = o.encounter_id
        JOIN source_patients AS s ON s.patient_source_id = e.patient_source_id
        JOIN facilities AS f ON f.facility_id = s.facility_id
        JOIN source_files AS sf ON sf.source_file_id = o.source_file_id
        WHERE e.encounter_id = ?
        ORDER BY o.observed_at DESC, o.observation_id DESC
        LIMIT 1
      `, [encounterId]);
      assert.deepEqual(rows, [{
        observation_id: latestObservationId,
        observed_at: "2025-03-20",
        received_at: "2025-03-20",
        source_record_ordinal: 3,
        facility_id: facilityB,
        patient_source_id: sourceB,
        patient_id: patient.insertId,
        original_filename: filename,
        checksum: checksum.toString("hex"),
      }]);
    });

    await t.test("dispense duration and appointment completion obey the data contract", async () => {
      const insertDispense = `
        INSERT INTO medication_dispenses
          (dispense_id, patient_source_id, facility_id, medication_code, dispense_date, days_supply, source_file_id)
        VALUES (?, ?, ?, 'SYN_MED_A', '2025-01-10', ?, ?)
      `;
      await assert.rejects(
        connection.execute(insertDispense, [`M-${suffix}`, sourceA, facilityA, 0, sourceFileId]),
        { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
      );
      await connection.execute(insertDispense, [`M-${suffix}`, sourceA, facilityA, 30, sourceFileId]);

      const insertAppointment = `
        INSERT INTO appointments
          (appointment_id, patient_source_id, facility_id, scheduled_at, status, completed_at, source_file_id)
        VALUES (?, ?, ?, '2025-01-10', ?, ?, ?)
      `;
      await assert.rejects(connection.execute(insertAppointment, [
        `A-${suffix}`, sourceA, facilityA, "MISSED", "2025-01-10", sourceFileId,
      ]), { code: "ER_CHECK_CONSTRAINT_VIOLATED" });
      await assert.rejects(connection.execute(insertAppointment, [
        `A-${suffix}`, sourceA, facilityA, "UNKNOWN", null, sourceFileId,
      ]), { code: "ER_CHECK_CONSTRAINT_VIOLATED" });
      await connection.execute(insertAppointment, [
        `A-${suffix}`, sourceA, facilityA, "COMPLETED", "2025-01-10", sourceFileId,
      ]);
    });
  } finally {
    try {
      await connection.rollback();
    } finally {
      connection.release();
    }
  }
});
