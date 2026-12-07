import type { Pool, RowDataPacket } from "mysql2/promise";
import { refreshFacilityDay } from "../analytics/queries.ts";
import { databaseErrorCode } from "../db/mysql.ts";
import { transaction } from "../db/transaction.ts";
import { refreshPatientAlerts } from "../monitoring/queries.ts";
import { enqueueRulePatients } from "./queue.ts";

type Work = RowDataPacket & {
  workId: number;
  kind: "facility_day" | "patient" | "rule";
  entityId: string;
  clinicalDate: string;
  attempts: number;
};

export async function processRefresh(pool: Pool) {
  return transaction(pool, async (connection) => {
    const [[work]] = await connection.query<Work[]>(`SELECT work_id AS workId, kind, entity_id AS entityId,
      clinical_date AS clinicalDate, attempts FROM refresh_queue WHERE available_at <= UTC_TIMESTAMP(6)
      ORDER BY available_at, work_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!work) return;

    // The key and its derived rows commit together. A disconnected worker releases the key on rollback.
    await connection.query("SAVEPOINT refresh_action");
    try {
      if (work.kind === "facility_day") {
        await refreshFacilityDay(connection, work.entityId, work.clinicalDate);
      } else {
        const id = Number(work.entityId);
        if (!Number.isSafeInteger(id) || id <= 0) throw new RangeError("Invalid refresh key");
        if (work.kind === "rule") await enqueueRulePatients(connection, id);
        else await refreshPatientAlerts(connection, id);
      }
      await connection.execute("DELETE FROM refresh_queue WHERE work_id = ?", [work.workId]);
      return { id: work.workId, status: "succeeded" as const };
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code === "ER_LOCK_DEADLOCK" || code === "PROTOCOL_CONNECTION_LOST") throw error;
      await connection.query("ROLLBACK TO SAVEPOINT refresh_action");
      const attempts = work.attempts + 1;
      const failed = attempts >= 5;
      await connection.execute(`UPDATE refresh_queue SET attempts = ?, failure_code = ?,
        available_at = IF(?, NULL, DATE_ADD(UTC_TIMESTAMP(6), INTERVAL ? SECOND)) WHERE work_id = ?`,
      [attempts, code.slice(0, 64), failed, 2 ** attempts, work.workId]);
      return { id: work.workId, status: failed ? "failed" as const : "retry" as const, code };
    }
  });
}
