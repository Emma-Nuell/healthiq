import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateMonitoringRule, type AcceptedObservation, type MonitoringRule } from "../../src/monitoring/evaluate-rule.ts";

const rule: MonitoringRule = {
  testCode: "HGB", operator: ">=", threshold: 11, minimumMatches: 2, windowDays: 7,
};

function fact(observationId: string, observedAt: string, value = 11, testCode = rule.testCode): AcceptedObservation {
  return { observationId, observedAt, value, testCode };
}

test("the inclusive window expires old qualifying values and ignores unrelated results", () => {
  const jan1 = fact("first", "2025-01-01");
  const jan7 = fact("boundary", "2025-01-07");
  const jan8 = fact("next", "2025-01-08", 12);
  const observations = [jan8, fact("below", "2025-01-02", 10), jan1, fact("other", "2025-01-03", 12, "CREAT"), jan7];
  const result = evaluateMonitoringRule(rule, observations);
  assert.deepEqual(result, [
    {
      triggerDate: "2025-01-07", windowStart: "2025-01-01", matchCount: 2,
      evidence: [
        { observationId: "first", observedAt: "2025-01-01", value: 11 },
        { observationId: "boundary", observedAt: "2025-01-07", value: 11 },
      ],
    },
    {
      triggerDate: "2025-01-08", windowStart: "2025-01-02", matchCount: 2,
      evidence: [
        { observationId: "boundary", observedAt: "2025-01-07", value: 11 },
        { observationId: "next", observedAt: "2025-01-08", value: 12 },
      ],
    },
  ]);
  assert.deepEqual(evaluateMonitoringRule(rule, observations, "2025-01-07"), [result[0]]);
});

test("one clinical day yields one deterministic trigger with supporting observations", () => {
  const observations = [fact("C", "2025-01-08"), fact("A", "2025-01-08"), fact("B", "2025-01-08")];
  const windows = evaluateMonitoringRule({ ...rule, windowDays: 1 }, observations);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].matchCount, 3);
  assert.deepEqual(windows[0].evidence.map(({ observationId }) => observationId), ["B", "C"]);
  assert.deepEqual(evaluateMonitoringRule({ ...rule, windowDays: 1 }, [...observations].reverse()), windows);
});

test("a late observation changes prior windows according to its clinical date", () => {
  const before = [fact("first", "2025-01-01", 9), fact("later", "2025-01-08", 10)];
  const lowRule: MonitoringRule = { ...rule, operator: "<=", threshold: 10 };
  assert.deepEqual(evaluateMonitoringRule(lowRule, before), []);
  const after = [...before, fact("late", "2025-01-02", 10)];
  assert.deepEqual(evaluateMonitoringRule(lowRule, after).map(({ triggerDate }) => triggerDate),
    ["2025-01-02", "2025-01-08"]);
});
