import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";

export async function refreshFacilityDay(connection: PoolConnection, facilityId: string, date: string) {
  const [[totals]] = await connection.execute<RowDataPacket[]>(`SELECT
      (SELECT COUNT(*) FROM source_patients s JOIN encounters e USING (patient_source_id)
        WHERE s.facility_id = f.facility_id AND e.encounter_at = ?) AS encounters,
      (SELECT COUNT(*) FROM source_patients s JOIN encounters e USING (patient_source_id)
        JOIN observations o USING (encounter_id)
        WHERE s.facility_id = f.facility_id AND o.observed_at = ?) AS observations,
      (SELECT COUNT(*) FROM appointments WHERE facility_id = f.facility_id AND scheduled_at = ?) AS appointments,
      (SELECT COUNT(*) FROM appointments WHERE facility_id = f.facility_id AND scheduled_at = ?
        AND status = 'MISSED') AS missedAppointments
    FROM facilities f WHERE f.facility_id = ?`, [date, date, date, date, facilityId]);
  if (!totals) return;
  await connection.execute(`INSERT INTO analytics_daily
      (facility_id, clinical_date, encounters, observations, appointments, missed_appointments)
    VALUES (?, ?, ?, ?, ?, ?) AS refreshed
    ON DUPLICATE KEY UPDATE encounters = refreshed.encounters, observations = refreshed.observations,
      appointments = refreshed.appointments, missed_appointments = refreshed.missed_appointments`,
  [facilityId, date, totals.encounters, totals.observations, totals.appointments, totals.missedAppointments]);
}

type AnalyticsFilters = {
  start: string;
  end: string;
  facilityId?: string;
  after: string;
  limit: number;
};

const sums = `CAST(COALESCE(SUM(a.encounters), 0) AS UNSIGNED) AS encounters,
  CAST(COALESCE(SUM(a.observations), 0) AS UNSIGNED) AS observations,
  CAST(COALESCE(SUM(a.appointments), 0) AS UNSIGNED) AS appointments,
  CAST(COALESCE(SUM(a.missed_appointments), 0) AS UNSIGNED) AS missedAppointments`;

export async function facilityAnalytics(pool: Pool, { start, end, facilityId, after, limit }: AnalyticsFilters) {
  const [rows] = await pool.execute<RowDataPacket[]>(`SELECT f.facility_id AS facilityId, f.facility_name AS facilityName,
      ${sums}, COUNT(CASE WHEN a.observations > 0 THEN 1 END) AS reportingDays,
      DATEDIFF(?, ?) + 1 AS daysInWindow
    FROM facilities f LEFT JOIN analytics_daily a ON a.facility_id = f.facility_id AND a.clinical_date BETWEEN ? AND ?
    WHERE f.facility_id > ? ${facilityId ? "AND f.facility_id = ?" : ""}
    GROUP BY f.facility_id, f.facility_name ORDER BY f.facility_id LIMIT ?`,
  [end, start, start, end, after, ...(facilityId ? [facilityId] : []), String(limit + 1)]);
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.facilityId ?? null : null };
}

export async function analyticsTrends(pool: Pool, { start, end, facilityId, after, limit }: AnalyticsFilters) {
  const [rows] = await pool.execute<RowDataPacket[]>(`SELECT a.clinical_date AS date, ${sums},
      COUNT(CASE WHEN a.observations > 0 THEN 1 END) AS reportingFacilities
    FROM analytics_daily a WHERE a.clinical_date BETWEEN ? AND ?
      ${after ? "AND a.clinical_date > ?" : ""} ${facilityId ? "AND a.facility_id = ?" : ""}
    GROUP BY a.clinical_date ORDER BY a.clinical_date LIMIT ?`,
  [start, end, ...(after ? [after] : []), ...(facilityId ? [facilityId] : []), String(limit + 1)]);
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.date ?? null : null };
}
