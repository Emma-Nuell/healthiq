import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { transaction } from "../db/transaction.ts";
import { referenceDate } from "../imports/contract.ts";
import type { Entity } from "../imports/contract.ts";

const insert = "INSERT INTO refresh_queue (kind, entity_id, clinical_date, available_at)";
const reset = "ON DUPLICATE KEY UPDATE available_at = UTC_TIMESTAMP(6), attempts = 0, failure_code = NULL";

const sources = {
  observations: {
    from: "observations r JOIN encounters e USING (encounter_id) JOIN source_patients s USING (patient_source_id)",
    id: "observation_id", facility: "s.facility_id", date: "r.observed_at",
  },
  encounters: {
    from: "encounters r JOIN source_patients s USING (patient_source_id)",
    id: "encounter_id", facility: "s.facility_id", date: "r.encounter_at",
  },
  appointments: {
    from: "appointments r",
    id: "appointment_id", facility: "r.facility_id", date: "r.scheduled_at",
  },
} as const;

type RefreshEntity = keyof typeof sources;

async function enqueueSourceRows(connection: PoolConnection, entity: RefreshEntity, ids?: string[]) {
  const { from, id, facility, date } = sources[entity];
  const filter = ids ? `AND r.${id} IN (${ids.map(() => "?").join(", ")})` : "";
  await connection.execute(`${insert}
    SELECT DISTINCT 'facility_day', ${facility}, ${date}, UTC_TIMESTAMP(6)
    FROM ${from} WHERE ${date} <= ? ${filter} ORDER BY ${facility}, ${date} ${reset}`,
  [referenceDate, ...(ids ?? [])]);
  if (entity === "observations") {
    await connection.execute(`${insert}
      SELECT DISTINCT 'patient', s.patient_id, ?, UTC_TIMESTAMP(6)
      FROM ${from} WHERE ${date} <= ? ${filter} ORDER BY s.patient_id ${reset}`,
    [referenceDate, referenceDate, ...(ids ?? [])]);
  }
}

export async function enqueueImportedRows(connection: PoolConnection, entity: Entity, ids: string[]) {
  if (!ids.length || (entity !== "observations" && entity !== "encounters" && entity !== "appointments")) return;
  await enqueueSourceRows(connection, entity, ids);
}

export async function enqueuePatients(connection: PoolConnection, ids: number[]) {
  const keys = [...new Set(ids)].sort((a, b) => a - b);
  await connection.execute(`${insert} VALUES ${keys.map(() => "('patient', ?, ?, UTC_TIMESTAMP(6))").join(", ")}
    ${reset}`, keys.flatMap((id) => [String(id), referenceDate]));
}

export async function enqueueRuleBackfill(connection: PoolConnection, ruleId: number) {
  await connection.execute(`${insert} VALUES ('rule', ?, ?, UTC_TIMESTAMP(6)) ${reset}`,
    [String(ruleId), referenceDate]);
}

export async function enqueueRulePatients(connection: PoolConnection, ruleId: number) {
  await connection.execute(`${insert}
    SELECT DISTINCT 'patient', s.patient_id, ?, UTC_TIMESTAMP(6)
    FROM observations o JOIN encounters e USING (encounter_id) JOIN source_patients s USING (patient_source_id)
    JOIN monitoring_rules r ON r.rule_id = ? AND r.test_code = o.test_code
    WHERE o.observed_at <= ? ORDER BY s.patient_id ${reset}`, [referenceDate, ruleId, referenceDate]);
}

export async function seedRefreshQueue(pool: Pool) {
  for (const entity of ["encounters", "appointments", "observations"] as const) {
    await transaction(pool, (connection) => enqueueSourceRows(connection, entity));
  }
}

export async function refreshStatus(pool: Pool) {
  const [[row]] = await pool.query<RowDataPacket[]>(`SELECT
    COUNT(CASE WHEN available_at IS NOT NULL THEN 1 END) AS pending,
    COUNT(CASE WHEN available_at IS NULL THEN 1 END) AS failed FROM refresh_queue`);
  return { pending: Number(row.pending), failed: Number(row.failed) };
}
