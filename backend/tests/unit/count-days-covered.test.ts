import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { countCoveredDays } from "../../src/coverage/count-days-covered.ts";

test("MED-001 counts unique covered days within the reporting window", async () => {
  const publicCases = new URL("../../../tests/public_acceptance_cases.json", import.meta.url);
  const { test_cases: cases } = JSON.parse(await readFile(publicCases, "utf8")) as {
    test_cases: { case_id: string }[];
  };
  const fixture = cases.find(({ case_id }) => case_id === "MED-001") as {
    intervals: { start: string; days_supply: number }[];
    window_start: string;
    window_end: string;
    expected_unique_covered_days: number;
  } | undefined;
  assert.ok(fixture, "The public acceptance cases must include MED-001");

  const dispenses = fixture.intervals.map(({ start, days_supply }) => ({
    dispenseDate: start,
    daysSupply: days_supply,
  }));
  assert.equal(countCoveredDays(dispenses, {
    start: fixture.window_start,
    end: fixture.window_end,
  }), fixture.expected_unique_covered_days);
  assert.equal(countCoveredDays(dispenses, {
    start: "2025-01-25",
    end: "2025-02-05",
  }), 12);
});

test("repeated and contained fills count once, and gaps stay uncovered", () => {
  const days = countCoveredDays([
    { dispenseDate: "2025-01-09", daysSupply: 2 },
    { dispenseDate: "2025-01-01", daysSupply: 5 },
    { dispenseDate: "2025-01-02", daysSupply: 2 },
    { dispenseDate: "2025-01-06", daysSupply: 2 },
    { dispenseDate: "2025-01-01", daysSupply: 5 },
  ], { start: "2025-01-01", end: "2025-01-10" });

  assert.equal(days, 9);
});

test("a one-day reporting window includes a fill on that day", () => {
  const window = { start: "2024-02-29", end: "2024-02-29" };
  assert.equal(countCoveredDays([], window), 0);
  assert.equal(countCoveredDays([{ dispenseDate: "2024-02-28", daysSupply: 1 }], window), 0);
  assert.equal(countCoveredDays([{ dispenseDate: "2024-02-29", daysSupply: 1 }], window), 1);
});
