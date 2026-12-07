import { referenceDate } from "../imports/contract.ts";

export const comparisons = ["=", ">", ">=", "<", "<="] as const;
type Comparison = typeof comparisons[number];
type DateWindow = { start: string; end: string };

export type CohortExpression =
  | { kind: "group"; operator: "AND" | "OR"; rules: CohortExpression[] }
  | {
    kind: "latestLab";
    testCode: string;
    operator: Comparison;
    value: number;
    window?: DateWindow;
  }
  | { kind: "age"; operator: Comparison; value: number }
  | { kind: "dateOfBirth"; operator: Comparison; value: string }
  | { kind: "sex"; operator: "="; value: string }
  | { kind: "missedAppointment"; window?: DateWindow }
  | { kind: "noVisitWithin"; days: number };

type CompiledPredicate = { sql: string; parameters: (string | number)[] };

// The outer query selects the active patient as p and its display source as display.
export function compileCohortExpression(expression: CohortExpression): CompiledPredicate {
  if (expression.kind === "group") {
    const children = expression.rules.map(compileCohortExpression);
    return {
      sql: `(${children.map(({ sql }) => sql).join(` ${expression.operator} `)})`,
      parameters: children.flatMap(({ parameters }) => parameters),
    };
  }

  if (expression.kind === "age") {
    return {
      sql: `COALESCE((display.date_of_birth <= ?
        AND TIMESTAMPDIFF(YEAR, display.date_of_birth, CAST(? AS DATE)) ${expression.operator} ?), FALSE)`,
      parameters: [referenceDate, referenceDate, expression.value],
    };
  }

  if (expression.kind === "dateOfBirth") {
    return {
      sql: `COALESCE(display.date_of_birth ${expression.operator} ?, FALSE)`,
      parameters: [expression.value],
    };
  }

  if (expression.kind === "sex") {
    return { sql: "COALESCE(TRIM(display.sex) = ?, FALSE)", parameters: [expression.value] };
  }

  if (expression.kind === "missedAppointment") {
    const { window } = expression;
    const end = window && window.end < referenceDate ? window.end : referenceDate;
    const dateFilter = window ? "a.scheduled_at BETWEEN ? AND ?" : "a.scheduled_at <= ?";
    return {
      sql: `EXISTS (
        SELECT 1 FROM source_patients s
        JOIN appointments a ON a.patient_source_id = s.patient_source_id
        WHERE s.patient_id = p.patient_id AND a.status = 'MISSED' AND ${dateFilter}
      )`,
      parameters: window ? [window.start, end] : [end],
    };
  }

  if (expression.kind === "noVisitWithin") {
    const start = new Date(Math.max(
      Date.parse("1000-01-01"), Date.parse(referenceDate) - expression.days * 86_400_000,
    )).toISOString().slice(0, 10);
    return {
      sql: `NOT EXISTS (
        SELECT 1 FROM source_patients s
        JOIN encounters e ON e.patient_source_id = s.patient_source_id
        WHERE s.patient_id = p.patient_id AND e.encounter_at BETWEEN ? AND ?
      )`,
      parameters: [start, referenceDate],
    };
  }

  const { testCode, operator, value, window } = expression;
  const dateFilter = window ? "o.observed_at BETWEEN ? AND ?" : "o.observed_at <= ?";
  const dateParameters = window ? [window.start, window.end] : [referenceDate];

  return {
    sql: `COALESCE((
      SELECT o.value_numeric
      FROM source_patients s
      JOIN encounters e ON e.patient_source_id = s.patient_source_id
      JOIN observations o ON o.encounter_id = e.encounter_id
      WHERE s.patient_id = p.patient_id AND o.test_code = ? AND ${dateFilter}
      ORDER BY o.observed_at DESC, o.observation_id DESC
      LIMIT 1
    ) ${operator} ?, FALSE)`,
    parameters: [testCode, ...dateParameters, value],
  };
}
