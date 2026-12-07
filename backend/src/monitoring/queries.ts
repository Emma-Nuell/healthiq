import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { audit, requireCurrentPermission } from "../auth/accounts.ts";
import type { Principal } from "../auth/credentials.ts";
import { transaction } from "../db/transaction.ts";
import { HttpProblem } from "../http/problem.ts";
import { referenceDate } from "../imports/contract.ts";
import { enqueuePatients, enqueueRuleBackfill } from "../refresh/queue.ts";
import { evaluateMonitoringRule, type AcceptedObservation, type MonitoringRule } from "./evaluate-rule.ts";

type RuleRow = RowDataPacket & MonitoringRule & { id: number; name: string };
const ruleColumns = `rule_id AS id, name, test_code AS testCode, comparison AS operator, threshold,
  minimum_matches AS minimumMatches, window_days AS windowDays`;

export async function createMonitoringRule(pool: Pool, actor: Principal, rule: MonitoringRule & { name: string }) {
  return transaction(pool, async (connection) => {
    await requireCurrentPermission(connection, actor, "reviewer");
    const [result] = await connection.execute<ResultSetHeader>(`INSERT INTO monitoring_rules
      (name, test_code, comparison, threshold, minimum_matches, window_days, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
    [rule.name, rule.testCode, rule.operator, rule.threshold, rule.minimumMatches, rule.windowDays, actor.accountId]);
    await enqueueRuleBackfill(connection, result.insertId);
    await audit(connection, actor.accountId, "monitoring_rule_created", String(result.insertId), { testCode: rule.testCode });
    return { id: result.insertId, ...rule, simulationOnly: true };
  });
}

export async function listMonitoringRules(pool: Pool, after: number, limit: number) {
  const [rows] = await pool.execute<RuleRow[]>(`SELECT ${ruleColumns} FROM monitoring_rules
    WHERE rule_id > ? ORDER BY rule_id LIMIT ?`, [after, String(limit + 1)]);
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null, simulationOnly: true };
}

export async function refreshPatientAlerts(connection: PoolConnection, patientId: number) {
  const [[patient]] = await connection.execute<RowDataPacket[]>(`SELECT merged_into_patient_id AS survivor
    FROM patients WHERE patient_id = ?`, [patientId]);
  if (!patient) return;
  if (patient.survivor !== null) {
    await connection.execute("UPDATE monitoring_alerts SET active = FALSE WHERE patient_id = ? AND active", [patientId]);
    await enqueuePatients(connection, [patient.survivor]);
    return;
  }
  const [rules] = await connection.query<RuleRow[]>(`SELECT ${ruleColumns} FROM monitoring_rules ORDER BY rule_id`);
  if (!rules.length) return;
  const [observations] = await connection.execute<(RowDataPacket & AcceptedObservation)[]>(`SELECT
      o.observation_id AS observationId, o.test_code AS testCode, o.observed_at AS observedAt, o.value_numeric AS value
    FROM source_patients s JOIN encounters e USING (patient_source_id) JOIN observations o USING (encounter_id)
    WHERE s.patient_id = ? AND o.observed_at <= ?`, [patientId, referenceDate]);

  for (const rule of rules) {
    const windows = evaluateMonitoringRule(rule, observations);
    for (let start = 0; start < windows.length; start += 100) {
      const page = windows.slice(start, start + 100);
      await connection.execute(`INSERT INTO monitoring_alerts
          (rule_id, patient_id, trigger_date, window_start, match_count, evidence, created_at)
        VALUES ${page.map(() => "(?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))").join(", ")} AS refreshed
        ON DUPLICATE KEY UPDATE active = TRUE,
          match_count = IF(acknowledged_at IS NULL, refreshed.match_count, monitoring_alerts.match_count),
          evidence = IF(acknowledged_at IS NULL, refreshed.evidence, monitoring_alerts.evidence)`,
      page.flatMap((window) => [rule.id, patientId, window.triggerDate, window.windowStart,
        window.matchCount, JSON.stringify(window.evidence)]));
    }
  }
}

export async function listAlerts(pool: Pool, filters: {
  after: number; limit: number; status?: "open" | "acknowledged"; patientId?: number;
}) {
  const { after, limit, status, patientId } = filters;
  const statusFilter = status === "open" ? "AND a.acknowledged_at IS NULL"
    : status === "acknowledged" ? "AND a.acknowledged_at IS NOT NULL" : "";
  const [rows] = await pool.execute<RowDataPacket[]>(`SELECT a.alert_id AS id, a.patient_id AS patientId,
      r.rule_id AS ruleId, r.name AS ruleName, r.test_code AS testCode, r.comparison AS operator,
      r.threshold, r.minimum_matches AS minimumMatches, a.trigger_date AS triggerDate, a.window_start AS windowStart,
      a.match_count AS matchCount, a.evidence, a.acknowledged_at AS acknowledgedAt, a.acknowledged_by AS acknowledgedBy,
      IF(a.acknowledged_at IS NULL, 'open', 'acknowledged') AS status
    FROM monitoring_alerts a JOIN monitoring_rules r USING (rule_id)
    WHERE a.active AND a.alert_id > ? ${statusFilter} ${patientId ? "AND a.patient_id = ?" : ""}
    ORDER BY a.alert_id LIMIT ?`, [after, ...(patientId ? [patientId] : []), String(limit + 1)]);
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null, simulationOnly: true };
}

export async function acknowledgeAlert(pool: Pool, actor: Principal, id: number) {
  return transaction(pool, async (connection) => {
    await requireCurrentPermission(connection, actor, "reviewer");
    const [[alert]] = await connection.execute<RowDataPacket[]>(`SELECT acknowledged_at AS acknowledgedAt
      FROM monitoring_alerts WHERE alert_id = ? AND active FOR UPDATE`, [id]);
    if (!alert) throw new HttpProblem(404, "ALERT_NOT_FOUND", "Alert does not exist");
    if (!alert.acknowledgedAt) {
      await connection.execute(`UPDATE monitoring_alerts SET acknowledged_at = UTC_TIMESTAMP(6), acknowledged_by = ?
        WHERE alert_id = ?`, [actor.accountId, id]);
      await audit(connection, actor.accountId, "monitoring_alert_acknowledged", String(id), {});
    }
    return { id, status: "acknowledged", simulationOnly: true };
  });
}
