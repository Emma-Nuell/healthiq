import type { Pool, RowDataPacket } from "mysql2/promise";
import { countCoveredDays } from "./count-days-covered.ts";

type CoverageRow = RowDataPacket & {
  patientId: number;
  dispenseDate: string | null;
  daysSupply: number | null;
};

export async function patientMedicationCoverage(
  pool: Pool, id: number, medicationCode: string, window: { start: string; end: string },
) {
  const [rows] = await pool.execute<CoverageRow[]>(`WITH target AS (
    SELECT COALESCE(merged_into_patient_id, patient_id) AS patientId FROM patients WHERE patient_id = ?
  )
  SELECT target.patientId, d.dispense_date AS dispenseDate, d.days_supply AS daysSupply
  FROM target
  LEFT JOIN source_patients s ON s.patient_id = target.patientId
  LEFT JOIN medication_dispenses d ON d.patient_source_id = s.patient_source_id
    AND d.medication_code = ? AND d.dispense_date <= ?
    AND DATEDIFF(CAST(? AS DATE), d.dispense_date) < d.days_supply`,
  [id, medicationCode, window.end, window.start]);
  const first = rows[0];
  if (!first) return;
  const dispenses = rows.flatMap(({ dispenseDate, daysSupply }) =>
    dispenseDate === null || daysSupply === null ? [] : [{ dispenseDate, daysSupply }]);
  return { patientId: first.patientId, medicationCode, window, coveredDays: countCoveredDays(dispenses, window) };
}
