import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { audit, requireCurrentPermission } from "../auth/accounts.ts";
import type { Principal } from "../auth/credentials.ts";
import { transaction } from "../db/transaction.ts";
import { HttpProblem } from "../http/problem.ts";
import { referenceDate } from "../imports/contract.ts";
import { compileCohortExpression, type CohortExpression } from "./compile-expression.ts";
import { readCohortExpression } from "./validate-expression.ts";

type Definition = RowDataPacket & {
  definitionId: number;
  name: string;
  expression: unknown;
};

type ExecutionInput = { definitionId: number } | { name: string; expression: CohortExpression };

export async function findDefinition(db: Pool | PoolConnection, accountId: number, definitionId: number) {
  const [[definition]] = await db.execute<Definition[]>(`SELECT definition_id AS definitionId, name, expression
    FROM cohort_definitions WHERE definition_id = ? AND owner_account_id = ?`, [definitionId, accountId]);
  if (!definition) throw new HttpProblem(404, "COHORT_DEFINITION_NOT_FOUND", "Cohort definition does not exist");
  return definition;
}

export async function executeCohort(pool: Pool, actor: Principal, input: ExecutionInput) {
  return transaction(pool, async (connection) => {
    await requireCurrentPermission(connection, actor, "viewer");
    let definitionId: number;
    let expression: CohortExpression;
    if ("definitionId" in input) {
      const definition = await findDefinition(connection, actor.accountId, input.definitionId);
      definitionId = definition.definitionId;
      expression = readCohortExpression(definition.expression);
    } else {
      const [definition] = await connection.execute<ResultSetHeader>(`INSERT INTO cohort_definitions
        (owner_account_id, name, expression) VALUES (?, ?, ?)`,
      [actor.accountId, input.name, JSON.stringify(input.expression)]);
      definitionId = definition.insertId;
      expression = input.expression;
    }

    const [run] = await connection.execute<ResultSetHeader>(`INSERT INTO cohort_runs
      (definition_id, reference_date) VALUES (?, ?)`, [definitionId, referenceDate]);
    const id = run.insertId;
    const predicate = compileCohortExpression(expression);
    const [result] = await connection.execute<ResultSetHeader>(`INSERT INTO cohort_results
      (run_id, patient_id, first_name, last_name, date_of_birth)
      SELECT ?, p.patient_id, display.first_name, display.last_name, display.date_of_birth
      FROM patients p
      LEFT JOIN source_patients display ON display.patient_source_id = (
        SELECT s.patient_source_id FROM source_patients s WHERE s.patient_id = p.patient_id
        ORDER BY s.patient_source_id LIMIT 1
      )
      WHERE p.merged_into_patient_id IS NULL AND ${predicate.sql}`,
    [id, ...predicate.parameters]);
    const count = result.affectedRows;
    await connection.execute("UPDATE cohort_runs SET result_count = ? WHERE run_id = ?", [count, id]);
    await audit(connection, actor.accountId, "cohort_executed", String(id), { definitionId, count });
    return { id, definitionId, referenceDate, count };
  });
}

type Run = RowDataPacket & { id: number; definitionId: number; referenceDate: string; count: number };

export async function findCohortRun(pool: Pool, accountId: number, id: number) {
  const [[run]] = await pool.execute<Run[]>(`SELECT r.run_id AS id, r.definition_id AS definitionId,
    r.reference_date AS referenceDate, r.result_count AS count
    FROM cohort_runs r JOIN cohort_definitions d ON d.definition_id = r.definition_id
    WHERE r.run_id = ? AND d.owner_account_id = ?`, [id, accountId]);
  if (!run) throw new HttpProblem(404, "COHORT_RUN_NOT_FOUND", "Cohort execution does not exist");
  return run;
}

type ResultRow = RowDataPacket & {
  patientId: number;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
};

export async function cohortRows(pool: Pool, runId: number, after: number, limit: number) {
  const [rows] = await pool.execute<ResultRow[]>(`SELECT patient_id AS patientId, first_name AS firstName,
    last_name AS lastName, date_of_birth AS dateOfBirth FROM cohort_results
    WHERE run_id = ? AND patient_id > ? ORDER BY patient_id LIMIT ?`, [runId, after, String(limit)]);
  return rows;
}
