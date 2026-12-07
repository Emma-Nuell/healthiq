import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createPlan } from "../../src/data-generator/config.ts";
import { generateDataset } from "../../src/data-generator/generate.ts";

test("generator profiles validate counts and incompatible rates", () => {
  const full = createPlan("full", 42);
  assert.deepEqual(full.counts, {
    facilities: 30,
    source_patients: 250_000,
    encounters: 2_000_000,
    observations: 8_000_000,
    medication_dispenses: 1_000_000,
    appointments: 700_000,
  });
  assert.equal(Object.values(full.counts).reduce((sum, count) => sum + count, 0), 11_950_030);
  assert.equal(full.people, 237_500);
  const overrides = createPlan("fixture", 7, { duplicates: 0.2, invalidObservations: 0 });
  assert.equal(overrides.people, 80);
  assert.equal(overrides.anomalies.invalidObservations, 0);
  assert.equal(createPlan("fixture", 7, { duplicates: 0 }).anomalies.demographicConflicts, 0);
  assert.throws(() => createPlan("fixture", -1), /unsigned 32-bit integer/);
  assert.throws(() => createPlan("fixture", 7, { lateObservations: 1.4 }), /between 0 and 1/);
  assert.throws(() => createPlan("fixture", 7, { duplicates: 0.01, demographicConflicts: 0.03 }), /enough duplicate/);
  assert.throws(() => createPlan("fixture", 7, { overlappingDispenses: 1 }), /base dispense/);
  assert.throws(() => createPlan("fixture", 7, { invalidObservations: 1 }), /valid observation/);
});

test("seed 42 reproduces the fixture, relationships, and anomaly counts", async (t) => {
  const temporaryRoot = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(temporaryRoot, "healthiq-fixture-")));
  assert.equal(dirname(temporary), temporaryRoot);
  t.after(() => rm(temporary, { recursive: true }));

  const output = join(temporary, "first");
  const repeat = join(temporary, "second");
  const plan = createPlan("fixture", 42);
  const manifest = await generateDataset(output, plan);
  assert.deepEqual(await generateDataset(repeat, plan), manifest);
  assert.deepEqual(
    await readFile(join(output, "dataset_manifest.json")),
    await readFile(join(repeat, "dataset_manifest.json")),
  );
  await assert.rejects(generateDataset(output, plan), /Output already exists/);

  const data = new Map<string, string[][]>();
  for (const [filename, metadata] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(output, filename));
    assert.deepEqual(await readFile(join(repeat, filename)), bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), metadata.sha256);
    assert.equal(bytes.length, metadata.bytes);
    const [header, ...records] = bytes.toString("utf8").trimEnd().split("\n");
    const supplied = await readFile(new URL(`../../../data/${filename}`, import.meta.url), "utf8");
    assert.equal(header, supplied.split(/\r?\n/, 1)[0]);
    assert.equal(records.length, metadata.rows);
    data.set(filename, records.map((row) => row.split(",")));
  }
  assert.equal(manifest.observation_counts.invalid, 12);
  assert.equal(manifest.observation_counts.accepted, 588);

  const patientRows = data.get("source_patients.csv")!;
  const patients = new Map(patientRows.map((row) => [row[0], row]));
  assert.equal(patients.size, patientRows.length);
  assert.equal(new Set(patientRows.map((row) => `${row[1]}:${row[2]}`)).size, patientRows.length);
  assert.equal(patientRows.filter((row) => !row[7]).length, 10);
  const originals = new Map(patientRows.slice(0, 95).map((row) => [row[2], row]));
  const aliases = patientRows.slice(95);
  let demographicConflicts = 0;
  for (const alias of aliases) {
    const original = originals.get(alias[2]);
    assert.ok(original);
    assert.notEqual(alias[1], original[1]);
    assert.notEqual(alias[3], original[3]);
    assert.equal(alias[4], original[4]);
    if (alias[5] !== original[5] || alias[6] !== original[6]) demographicConflicts++;
  }
  assert.equal(aliases.length, 5);
  assert.equal(demographicConflicts, 3);

  const visits = data.get("encounters.csv")!;
  const encounterIds = new Set(visits.map((row) => row[0]));
  assert.equal(encounterIds.size, visits.length);
  for (const visit of visits) assert.equal(visit[2], patients.get(visit[1])?.[1]);
  assert.ok(visits.slice(1).some((row, index) => row[3] < visits[index][3]));

  const units = new Map([
    ["HBA1C", "%"], ["HIV_VL", "copies/mL"], ["CREAT", "mg/dL"],
    ["HGB", "g/dL"], ["GLU_FAST", "mg/dL"], ["SYS_BP", "mmHg"],
  ]);
  const seen = new Set<string>();
  const observedReasons: Record<string, number> = {};
  let late = 0;
  for (const [id, encounter, code, value, unit, observed, received] of data.get("observations.csv")!) {
    if (Date.parse(received) - Date.parse(observed) >= 30 * 86_400_000) late++;
    let reason: string | undefined;
    if (value === "") reason = "missing_value";
    else if (!Number.isFinite(Number(value))) reason = "non_finite_value";
    else if (!units.has(code)) reason = "unknown_test";
    else if (unit !== units.get(code)) reason = "wrong_unit";
    else if (observed > manifest.reference_date) reason = "future_date";
    else if (seen.has(id)) reason = "duplicate_id";
    else if (!encounterIds.has(encounter)) reason = "unknown_encounter";
    if (reason) observedReasons[reason] = (observedReasons[reason] ?? 0) + 1;
    else seen.add(id);
  }
  assert.equal(late, 60);
  assert.equal(seen.size, 588);
  assert.deepEqual(observedReasons, manifest.observation_counts.invalid_by_reason);

  const supplies = data.get("medication_dispenses.csv")!;
  assert.deepEqual(supplies[0].slice(1, 6), ["SP00000001", "F001", "SYN_MED_A", "2025-01-01", "30"]);
  assert.deepEqual(supplies[85].slice(1, 6), ["SP00000001", "F001", "SYN_MED_A", "2025-01-20", "22"]);
  for (const [index, extra] of supplies.slice(85).entries()) {
    assert.deepEqual(extra.slice(1, 4), supplies[index].slice(1, 4));
    assert.equal(Date.parse(extra[4]) - Date.parse(supplies[index][4]), 19 * 86_400_000);
  }
  for (const appointment of data.get("appointments.csv")!) {
    assert.equal(appointment[2], patients.get(appointment[1])?.[1]);
    assert.equal(Boolean(appointment[5]), appointment[4] === "COMPLETED");
  }
});
