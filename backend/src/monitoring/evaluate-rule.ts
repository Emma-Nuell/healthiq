import { isCalendarDate } from "../calendar-date.ts";
import { observationUnits, referenceDate } from "../imports/contract.ts";

export type MonitoringRule = {
  testCode: string;
  operator: ">=" | "<=";
  threshold: number;
  minimumMatches: number;
  windowDays: number;
};

export type AcceptedObservation = {
  observationId: string;
  testCode: string;
  observedAt: string;
  value: number;
};

type TriggeredWindow = {
  triggerDate: string;
  windowStart: string;
  matchCount: number;
  evidence: Pick<AcceptedObservation, "observationId" | "observedAt" | "value">[];
};

const millisecondsPerDay = 86_400_000;
const earliestDay = Date.parse("1000-01-01") / millisecondsPerDay;

// Each input is an accepted observation for one active patient.
export function evaluateMonitoringRule(
  rule: MonitoringRule, observations: readonly AcceptedObservation[], asOf = referenceDate,
): TriggeredWindow[] {
  if (!Object.hasOwn(observationUnits, rule.testCode) || (rule.operator !== ">=" && rule.operator !== "<=") ||
    !Number.isFinite(rule.threshold) || !Number.isSafeInteger(rule.minimumMatches) || rule.minimumMatches < 1 ||
    !Number.isSafeInteger(rule.windowDays) || rule.windowDays < 1 || !isCalendarDate(asOf)) {
    throw new RangeError("Provide a supported test code, comparison, positive window and match limit, and reference date");
  }

  const matches = observations.filter((observation) => observation.testCode === rule.testCode &&
    observation.observedAt <= asOf && (rule.operator === ">="
      ? observation.value >= rule.threshold
      : observation.value <= rule.threshold))
    .map(({ observationId, observedAt, value }) => ({
      observationId, observedAt, value, day: Date.parse(observedAt) / millisecondsPerDay,
    }));
  matches.sort((a, b) => a.day - b.day ||
    (a.observationId < b.observationId ? -1 : Number(a.observationId > b.observationId)));

  const triggered: TriggeredWindow[] = [];
  let start = 0;
  let end = 0;
  while (end < matches.length) {
    const anchor = matches[end];
    const cutoff = Math.max(earliestDay, anchor.day - rule.windowDays + 1);
    // Advance through the whole clinical day so one day produces one review window.
    do { end++; } while (matches[end]?.day === anchor.day);
    while (matches[start].day < cutoff) start++;
    const matchCount = end - start;
    if (matchCount < rule.minimumMatches) continue;

    triggered.push({
      triggerDate: anchor.observedAt,
      windowStart: new Date(cutoff * millisecondsPerDay).toISOString().slice(0, 10),
      matchCount,
      evidence: matches.slice(end - rule.minimumMatches, end)
        .map(({ observationId, observedAt, value }) => ({ observationId, observedAt, value })),
    });
  }
  return triggered;
}
