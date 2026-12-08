import type { Pool, RowDataPacket } from "mysql2/promise";

type PatientRow = RowDataPacket & {
  patientId: number;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  facilityIds: string[];
};

export async function searchPatients(
  pool: Pool,
  filters: {
    id?: number;
    name?: string;
    facilityId?: string;
    after: number;
    limit: number;
  },
) {
  const { id, name, facilityId, after, limit } = filters;
  const where = ["p.merged_into_patient_id IS NULL", "p.patient_id > ?"];
  const parameters: (string | number)[] = [after];
  if (id !== undefined) {
    where.push(`p.patient_id = (SELECT COALESCE(merged_into_patient_id, patient_id)
      FROM patients WHERE patient_id = ?)`);
    parameters.push(id);
  }
  if (name !== undefined) {
    where.push(`EXISTS (SELECT 1 FROM source_patients n WHERE n.patient_id = p.patient_id
      AND CONCAT_WS(' ', NULLIF(TRIM(n.first_name), ''), NULLIF(TRIM(n.last_name), ''))
        COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!')`);
    parameters.push(`%${name.replace(/[!%_]/g, "!$&")}%`);
  }
  if (facilityId !== undefined) {
    where.push(`EXISTS (SELECT 1 FROM source_patients f
      WHERE f.patient_id = p.patient_id AND f.facility_id = ?)`);
    parameters.push(facilityId);
  }
  const [rows] = await pool.execute<PatientRow[]>(
    `WITH page AS (
      SELECT p.patient_id FROM patients p WHERE ${where.join(" AND ")}
        ORDER BY p.patient_id LIMIT ?
    )
    SELECT page.patient_id AS patientId, s.first_name AS firstName, s.last_name AS lastName,
      s.date_of_birth AS dateOfBirth, COALESCE((SELECT JSON_ARRAYAGG(f.facility_id)
        FROM (SELECT DISTINCT facility_id FROM source_patients WHERE patient_id = page.patient_id) f),
        JSON_ARRAY()) AS facilityIds
    FROM page LEFT JOIN source_patients s ON s.patient_source_id = (
      SELECT s0.patient_source_id FROM source_patients s0 WHERE s0.patient_id = page.patient_id
      ORDER BY s0.patient_source_id LIMIT 1) ORDER BY page.patient_id`,
    [...parameters, String(limit + 1)],
  );
  const items = rows
    .slice(0, limit)
    .map((row) => ({ ...row, facilityIds: row.facilityIds.sort() }));
  return {
    items,
    nextCursor: rows.length > limit ? (items.at(-1)?.patientId ?? null) : null,
  };
}

export const eventTypes = [
  "appointment",
  "dispense",
  "encounter",
  "observation",
] as const;
type EventType = (typeof eventTypes)[number];
export type TimelineCursor = {
  patient: number;
  eventDate: string;
  eventType: EventType;
  eventId: string;
};
type EventRow = RowDataPacket &
  Omit<TimelineCursor, "patient"> & {
    facilityId: string;
    facilityName: string;
    patientSourceId: string;
    receivedAt: string | null;
    sourceFileId: number;
    sourceRecordOrdinal: number | null;
    details: Record<string, unknown>;
  };

export async function patientTimeline(
  pool: Pool,
  id: number,
  limit: number,
  cursor?: TimelineCursor,
) {
  const position = cursor
    ? "AND (eventDate, eventType, eventId) < (?, ?, ?)"
    : "";
  const params = cursor
    ? [cursor.eventDate, cursor.eventType, cursor.eventId]
    : [];
  // Resolve the ID, collect linked source events, and page in one database snapshot.
  const [rows] = await pool.execute<(EventRow & { patientId: number })[]>(
    `WITH target AS (
      SELECT COALESCE(merged_into_patient_id, patient_id) AS patientId FROM patients WHERE patient_id = ?
    ), linked AS (
      SELECT s.patient_source_id, s.facility_id FROM source_patients s
        JOIN target ON target.patientId = s.patient_id
    ), events AS (
      SELECT e.encounter_id AS eventId, 'encounter' AS eventType, e.encounter_at AS eventDate,
        s.facility_id AS facilityId, s.patient_source_id AS patientSourceId, e.received_at AS receivedAt,
        e.source_file_id AS sourceFileId, e.source_record_ordinal AS sourceRecordOrdinal,
        JSON_OBJECT('type', e.encounter_type) AS details
        FROM linked s JOIN encounters e USING (patient_source_id)
      UNION ALL
      SELECT o.observation_id, 'observation', o.observed_at, s.facility_id, s.patient_source_id,
        o.received_at, o.source_file_id, o.source_record_ordinal,
        JSON_OBJECT('encounterId', e.encounter_id, 'testCode', o.test_code, 'value', o.value_numeric, 'unit', o.unit)
        FROM linked s JOIN encounters e USING (patient_source_id) JOIN observations o USING (encounter_id)
      UNION ALL
      SELECT d.dispense_id, 'dispense', d.dispense_date, d.facility_id, s.patient_source_id,
        d.received_at, d.source_file_id, d.source_record_ordinal,
        JSON_OBJECT('medicationCode', d.medication_code, 'daysSupply', d.days_supply)
        FROM linked s JOIN medication_dispenses d USING (patient_source_id)
      UNION ALL
      SELECT a.appointment_id, 'appointment', a.scheduled_at, a.facility_id, s.patient_source_id,
        NULL, a.source_file_id, a.source_record_ordinal,
        JSON_OBJECT('status', a.status, 'completedAt', a.completed_at)
        FROM linked s JOIN appointments a USING (patient_source_id)
    ), page AS (
      SELECT * FROM events WHERE TRUE ${position} ORDER BY eventDate DESC, eventType DESC, eventId DESC LIMIT ?
    )
    SELECT target.patientId, page.*, f.facility_name AS facilityName
      FROM target LEFT JOIN page ON TRUE LEFT JOIN facilities f ON f.facility_id = page.facilityId
      ORDER BY page.eventDate DESC, page.eventType DESC, page.eventId DESC`,
    [id, ...params, String(limit + 1)],
  );
  if (!rows.length) return;
  const patientId = rows[0].patientId;
  if (cursor && cursor.patient !== patientId)
    return { patientId, stale: true as const };
  const items = rows
    .filter((row) => row.eventId !== null)
    .slice(0, limit)
    .map((row) => ({
      eventId: row.eventId,
      eventType: row.eventType,
      eventDate: row.eventDate,
      facilityId: row.facilityId,
      facilityName: row.facilityName,
      patientSourceId: row.patientSourceId,
      receivedAt: row.receivedAt,
      sourceFileId: row.sourceFileId,
      sourceRecordOrdinal: row.sourceRecordOrdinal,
      details: row.details,
    }));
  const last = items.at(-1);
  const next =
    last && rows.length > limit
      ? {
          patient: patientId,
          eventDate: last.eventDate,
          eventType: last.eventType,
          eventId: last.eventId,
        }
      : null;
  return {
    patientId,
    items,
    nextCursor: next
      ? Buffer.from(JSON.stringify(next)).toString("base64url")
      : null,
  };
}
