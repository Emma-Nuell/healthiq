import { isCalendarDate } from "../calendar-date.ts";
import { HttpProblem, readObject } from "../http/problem.ts";
import { observationUnits } from "../imports/contract.ts";
import { comparisons, type CohortExpression } from "./compile-expression.ts";

function invalid(message: string): never {
  throw new HttpProblem(400, "INVALID_COHORT_EXPRESSION", message);
}

function readWindow(value: unknown) {
  if (value === undefined) return;
  const { start, end } = readObject(value);
  if (!isCalendarDate(start) || !isCalendarDate(end) || start > end) {
    invalid("Provide an inclusive date window with start on or before end");
  }
  return { start, end };
}

function readComparison(value: unknown) {
  return comparisons.find((comparison) => comparison === value) ?? invalid("Provide a supported comparison");
}

export function readCohortExpression(input: unknown): CohortExpression {
  let remaining = 64;
  function read(input: unknown, depth: number): CohortExpression {
    if (--remaining < 0 || depth > 8) invalid("Use at most 64 expression nodes and eight levels");
    const rule = readObject(input);
    if (rule.kind === "group") {
      if (rule.operator !== "AND" && rule.operator !== "OR") invalid("Use AND or OR for a group");
      if (!Array.isArray(rule.rules) || rule.rules.length === 0) invalid("Provide at least one rule per group");
      return { kind: "group", operator: rule.operator, rules: rule.rules.map((child) => read(child, depth + 1)) };
    }
    if (rule.kind === "age") {
      if (typeof rule.value !== "number" || !Number.isSafeInteger(rule.value) || rule.value < 0) {
        invalid("Provide age in nonnegative whole years");
      }
      return { kind: "age", operator: readComparison(rule.operator), value: rule.value };
    }
    if (rule.kind === "dateOfBirth") {
      if (!isCalendarDate(rule.value)) invalid("Provide a valid date of birth in YYYY-MM-DD form");
      return { kind: "dateOfBirth", operator: readComparison(rule.operator), value: rule.value };
    }
    if (rule.kind === "sex") {
      if (rule.operator !== "=" || typeof rule.value !== "string" || !rule.value.trim() || [...rule.value.trim()].length > 32) {
        invalid("Provide = and a sex value of 1 to 32 characters");
      }
      return { kind: "sex", operator: "=", value: rule.value.trim() };
    }
    if (rule.kind === "missedAppointment") {
      return { kind: "missedAppointment", window: readWindow(rule.window) };
    }
    if (rule.kind === "noVisitWithin") {
      const { days } = rule;
      if (typeof days !== "number" || !Number.isSafeInteger(days) || days < 0) {
        invalid("Provide the visit lookback in nonnegative whole days");
      }
      return { kind: "noVisitWithin", days };
    }
    if (rule.kind !== "latestLab") invalid("Provide a supported cohort rule");
    const { testCode, value } = rule;
    if (typeof testCode !== "string" || !Object.hasOwn(observationUnits, testCode)) {
      invalid("Provide a supported lab test code");
    }
    if (typeof value !== "number" || !Number.isFinite(value)) invalid("Provide a finite lab comparison value");
    return { kind: "latestLab", testCode, operator: readComparison(rule.operator), value, window: readWindow(rule.window) };
  }
  return read(input, 1);
}
