import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { columns } from "./contract.ts";
import type { Entity } from "./contract.ts";
import { transaction } from "../db/transaction.ts";
import { enqueueImportedRows } from "../refresh/queue.ts";
import { incrementProgress, lockClaim } from "./jobs.ts";
import type { ClaimedJob } from "./jobs.ts";
import type { CheckedRecord, Field, RejectedRecord, ValidRecord } from "./validate.ts";

function parameters(count: number) {
  return Array<string>(count).fill("?").join(", ");
}

async function insertRows(connection: PoolConnection, table: string, fields: readonly string[], values: Field[][]) {
  if (values.length === 0) return;
  const template = `(${parameters(fields.length)})`;
  await connection.execute(
    `INSERT INTO ${table} (${fields.join(", ")}) VALUES ${values.map(() => template).join(", ")}`,
    values.flat(),
  );
}

async function existingById(
  connection: PoolConnection, table: string, idColumn: string, selected: readonly string[], ids: string[],
) {
  if (ids.length === 0) return new Map<string, RowDataPacket>();
  const keys = [...new Set(ids)];
  const [results] = await connection.execute<RowDataPacket[]>(
    `SELECT ${selected.join(", ")} FROM ${table} WHERE ${idColumn} IN (${parameters(keys.length)})`,
    keys,
  );
  return new Map(results.map((row) => [String(row[idColumn]), row]));
}

const needsPatient = new Set<Entity>(["encounters", "medication_dispenses", "appointments"]);
const needsFacility = new Set<Entity>(["source_patients", "medication_dispenses", "appointments"]);

async function references(connection: PoolConnection, entity: Entity, rows: ValidRecord[]) {
  const patients = needsPatient.has(entity)
    ? await existingById(connection, "source_patients", "patient_source_id", ["patient_source_id", "facility_id"],
      rows.map((row) => String(row.fields.patient_source_id))) : undefined;
  const facilities = needsFacility.has(entity)
    ? await existingById(connection, "facilities", "facility_id", ["facility_id"],
      rows.map((row) => String(row.fields.facility_id))) : undefined;
  const encounters = entity === "observations"
    ? await existingById(connection, "encounters", "encounter_id", ["encounter_id"],
      rows.map((row) => String(row.fields.encounter_id))) : undefined;
  return { patients, facilities, encounters };
}

function reject(row: ValidRecord, code: string, message: string): RejectedRecord {
  return { ok: false, ordinal: row.ordinal, id: row.id, code, message };
}

function checkReferences(entity: Entity, row: ValidRecord, parents: Awaited<ReturnType<typeof references>>) {
  const patient = parents.patients?.get(String(row.fields.patient_source_id));
  if (parents.patients && !patient) return reject(row, "UNKNOWN_SOURCE_PATIENT", "Source patient does not exist");
  if (entity === "encounters" && patient?.facility_id !== row.fields.facility_id) {
    return reject(row, "ENCOUNTER_FACILITY_MISMATCH", "Encounter facility differs from the source patient facility");
  }
  if (parents.facilities && !parents.facilities.has(String(row.fields.facility_id))) {
    return reject(row, "UNKNOWN_FACILITY", "Facility does not exist");
  }
  if (parents.encounters && !parents.encounters.has(String(row.fields.encounter_id))) {
    return reject(row, "UNKNOWN_ENCOUNTER", "Encounter does not exist");
  }
}

function localKey(facility: Field, local: Field) {
  return JSON.stringify([facility, local]);
}

async function existingLocalIds(connection: PoolConnection, rows: ValidRecord[]) {
  if (rows.length === 0) return new Map<string, string>();
  const [keys] = await connection.execute<RowDataPacket[]>(`
    SELECT patient_source_id, facility_id, local_patient_id FROM source_patients
    WHERE (facility_id, local_patient_id) IN (${rows.map(() => "(?, ?)").join(", ")})
  `, rows.flatMap(({ fields }) => [fields.facility_id, fields.local_patient_id]));
  return new Map(keys.map((key) => [localKey(key.facility_id, key.local_patient_id), String(key.patient_source_id)]));
}

async function allocatePatients(connection: PoolConnection, count: number) {
  if (count === 0) return [];
  const [[row]] = await connection.query<(RowDataPacket & { increment_by: number })[]>(
    "SELECT @@SESSION.auto_increment_increment AS increment_by",
  );
  // Every row in this simple INSERT gets a generated ID. MySQL reserves the range for the statement.
  const [result] = await connection.query<ResultSetHeader>(`
    INSERT INTO patients (merged_into_patient_id) VALUES ${Array<string>(count).fill("(NULL)").join(", ")}
  `);
  return Array.from({ length: count }, (_, offset) => result.insertId + offset * row.increment_by);
}

export async function writeBatch(pool: Pool, job: ClaimedJob, batch: CheckedRecord[]) {
  if (batch.length === 0) return;
  await transaction(pool, async (connection) => {
    const previous = await lockClaim(connection, job);
    const end = batch[batch.length - 1].ordinal;
    if (batch[0].ordinal !== previous + 1 || end !== previous + batch.length) {
      throw new Error("Import batch does not follow its last committed checkpoint");
    }
    const { entity } = job;
    const valid = batch.filter((row) => row.ok);
    const rejected = batch.filter((row) => !row.ok);
    const fields = columns[entity].filter((name) => entity !== "encounters" || name !== "facility_id");
    const idColumn = fields[0];
    const parents = await references(connection, entity, valid);
    const stored = await existingById(connection, entity, idColumn, [...fields, "source_file_id"], valid.map((row) => row.id));
    const localIds = entity === "source_patients" ? await existingLocalIds(connection, valid) : undefined;
    const skippedObservations = new Set<string>();
    if (entity === "observations" && valid.length > 0) {
      const ids = [...new Set(valid.map((row) => row.id))];
      const [seen] = await connection.execute<RowDataPacket[]>(`
        SELECT observation_id FROM import_skipped_observations
        WHERE job_id = ? AND observation_id IN (${parameters(ids.length)})
      `, [job.job_id, ...ids]);
      for (const record of seen) skippedObservations.add(String(record.observation_id));
    }

    const additions: ValidRecord[] = [];
    const pending = new Map<string, ValidRecord>();
    const newSkippedObservations: string[] = [];
    let skipped = 0;
    for (const row of valid) {
      const relationshipError = checkReferences(entity, row, parents);
      if (relationshipError) {
        rejected.push(relationshipError);
        continue;
      }

      const prior = stored.get(row.id);
      const current = pending.get(row.id);
      if (entity === "observations" &&
          (current || prior?.source_file_id === job.source_file_id || skippedObservations.has(row.id))) {
        rejected.push(reject(row, "DUPLICATE_OBSERVATION_ID", "Observation ID already appeared in this import"));
        continue;
      }

      const previousFields = prior ?? current?.fields;
      if (previousFields) {
        if (fields.every((field) => previousFields[field] === row.fields[field])) {
          skipped++;
          if (entity === "observations") {
            skippedObservations.add(row.id);
            newSkippedObservations.push(row.id);
          }
        } else {
          rejected.push(reject(row, "CONFLICTING_SOURCE_RECORD", "Source ID already exists with different values"));
        }
        continue;
      }
      if (localIds) {
        const key = localKey(row.fields.facility_id, row.fields.local_patient_id);
        if (localIds.has(key)) {
          rejected.push(reject(row, "CONFLICTING_LOCAL_PATIENT_ID", "Facility and local patient ID already belong to another source patient"));
          continue;
        }
        localIds.set(key, row.id);
      }
      pending.set(row.id, row);
      additions.push(row);
    }

    const patients = entity === "source_patients" ? await allocatePatients(connection, additions.length) : undefined;
    await insertRows(connection, entity, [
      ...fields, ...(patients ? ["patient_id"] : []), "source_file_id", "source_record_ordinal",
    ], additions.map((row, index) => [
      ...fields.map((field) => row.fields[field]), ...(patients ? [patients[index]] : []), job.source_file_id, row.ordinal,
    ]));
    await enqueueImportedRows(connection, entity, additions.map((row) => row.id));
    await insertRows(connection, "import_errors", ["job_id", "record_ordinal", "source_record_id", "error_code", "message"],
      rejected.map((row) => [job.job_id, row.ordinal, row.id, row.code, row.message]));
    await insertRows(connection, "import_skipped_observations", ["job_id", "observation_id"],
      newSkippedObservations.map((id) => [job.job_id, id]));
    await incrementProgress(connection, job, end, additions.length, skipped, rejected.length);
  });
}
