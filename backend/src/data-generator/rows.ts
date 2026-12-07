import type { GenerationPlan } from "./config.ts";
import { columns, referenceDate } from "../imports/contract.ts";
export { referenceDate };

const millisecondsPerDay = 86_400_000;
const clinicalStart = Date.UTC(2024, 0, 1) / millisecondsPerDay;
const dispenseStart = Date.UTC(2025, 0, 1) / millisecondsPerDay;
const birthStart = Date.UTC(1940, 0, 1) / millisecondsPerDay;
const referenceDay = Date.UTC(2026, 10, 1) / millisecondsPerDay;

function date(day: number): string {
  return new Date(day * millisecondsPerDay).toISOString().slice(0, 10);
}

// Mix the seed and a row index so parents can be reconstructed without storing them.
function sample(seed: number, index: number, field: number, upperBound: number): number {
  let value = seed ^ Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(field, 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return ((value ^ (value >>> 16)) >>> 0) % upperBound;
}

function selected(index: number, total: number, count: number): boolean {
  return Math.floor((index + 1) * count / total) > Math.floor(index * count / total);
}

function id(prefix: string, index: number, digits = 8): string {
  return prefix + String(index + 1).padStart(digits, "0");
}

const givenNames = [
  "Amina", "Bisi", "Chidi", "Dami", "Ejiro", "Fatima", "Ife", "Jide",
  "Kemi", "Ladi", "Musa", "Ngozi", "Obi", "Sade", "Tunde", "Zainab",
];
const familyNames = [
  "Adeyemi", "Akpan", "Bello", "Danladi", "Eze", "Giwa", "Hassan", "Ibrahim",
  "Kalu", "Lawal", "Madu", "Nwosu", "Okoro", "Oni", "Sani", "Udo",
];

function sourceIdentity(plan: GenerationPlan, index: number) {
  const alias = index >= plan.people;
  const aliasIndex = index - plan.people;
  const person = alias ? aliasIndex % plan.people : index;
  const home = person % plan.counts.facilities;
  const aliasRound = alias ? Math.floor(aliasIndex / plan.people) : 0;
  const availableFacilities = plan.counts.facilities - 1;
  const facility = alias ? (home + 1 + aliasRound % availableFacilities) % plan.counts.facilities : home;
  const localNumber = person + Math.floor(aliasRound / availableFacilities) * plan.counts.source_patients;
  return { person, alias, aliasIndex, facilityId: id("F", facility, 3), localId: id("PAT-", localNumber) };
}

function encounterDay(plan: GenerationPlan, index: number): number {
  return clinicalStart + sample(plan.seed, index, 10, referenceDay - clinicalStart - 3);
}

function* facilities(plan: GenerationPlan) {
  const regions = ["North", "South", "East", "West", "Central"];
  for (let index = 0; index < plan.counts.facilities; index++) {
    const facilityId = id("F", index, 3);
    yield [
      facilityId, `Synthetic Facility ${facilityId}`, regions[sample(plan.seed, index, 1, regions.length)],
      index % 2 === 0 ? "CLINIC" : "HOSPITAL",
    ];
  }
}

function* sourcePatients(plan: GenerationPlan) {
  for (let index = 0; index < plan.counts.source_patients; index++) {
    const { person, alias, aliasIndex, facilityId, localId } = sourceIdentity(plan, index);
    const given = givenNames[sample(plan.seed, person, 2, givenNames.length)];
    const family = familyNames[sample(plan.seed, person, 3, familyNames.length)];
    const conflict = alias && selected(aliasIndex, plan.anomalies.duplicates, plan.anomalies.demographicConflicts);
    const birthday = birthStart + sample(plan.seed, person, 4, 27_395) + (conflict && index % 2 === 0 ? 365 : 0);
    const female = sample(plan.seed, person, 5, 2) === 0;
    const sex = female !== (conflict && index % 2 !== 0) ? "F" : "M";
    const phone = selected(index, plan.counts.source_patients, plan.anomalies.missingContact)
      ? "" : id("SYN-CONTACT-", person);
    yield [
      id("SP", index), facilityId, localId, alias ? given.slice(0, -1) : given, family,
      date(birthday), sex, phone, date(clinicalStart + sample(plan.seed, index, 6, 365)),
    ];
  }
}

function* encounters(plan: GenerationPlan) {
  const types = ["OUTPATIENT", "INPATIENT", "EMERGENCY"];
  for (let index = 0; index < plan.counts.encounters; index++) {
    const source = index % plan.counts.source_patients;
    const day = encounterDay(plan, index);
    yield [
      id("E", index), id("SP", source), sourceIdentity(plan, source).facilityId,
      date(day), types[sample(plan.seed, index, 11, types.length)], date(day + sample(plan.seed, index, 12, 8)),
    ];
  }
}

const measurements = [
  ["HBA1C", "%", 47, 108],
  ["HIV_VL", "copies/mL", 0, 12500],
  ["CREAT", "mg/dL", 4, 23],
  ["HGB", "g/dL", 80, 163],
  ["GLU_FAST", "mg/dL", 650, 2150],
  ["SYS_BP", "mmHg", 950, 1800],
] as const;

export const invalidReasons = [
  "missing_value", "non_finite_value", "wrong_unit", "future_date", "unknown_test",
  "duplicate_id", "unknown_encounter",
] as const;
export type InvalidReason = typeof invalidReasons[number];

function* observations(plan: GenerationPlan, rejected: Record<InvalidReason, number>) {
  let lastValidId = "";
  let invalidIndex = 0;
  const lateStart = sample(plan.seed, 0, 25, plan.counts.observations);
  for (let index = 0; index < plan.counts.observations; index++) {
    const encounter = Math.floor(index * plan.counts.encounters / plan.counts.observations);
    const measurement = measurements[sample(plan.seed, index, 20, measurements.length)];
    const [code, expectedUnit, min, max] = measurement;
    let observationId = id("O", index);
    let encounterId = id("E", encounter);
    let testCode: string = code;
    let unit: string = expectedUnit;
    let value: string | number = (min + sample(plan.seed, index, 21, max - min + 1)) / 10;
    let day = encounterDay(plan, encounter) + sample(plan.seed, index, 22, 3);
    const late = (index + lateStart) % plan.counts.observations < plan.anomalies.lateObservations;
    const delay = late ? 30 + sample(plan.seed, index, 23, 61) : sample(plan.seed, index, 24, 7);

    if (selected(index, plan.counts.observations, plan.anomalies.invalidObservations)) {
      const reason = invalidReasons[invalidIndex++ % invalidReasons.length];
      rejected[reason]++;
      switch (reason) {
        case "missing_value": value = ""; break;
        case "non_finite_value": value = "Infinity"; break;
        case "wrong_unit": unit = "WRONG_UNIT"; break;
        case "future_date": day = referenceDay + 1; break;
        case "unknown_test": testCode = "UNKNOWN_TEST"; break;
        case "duplicate_id": observationId = lastValidId; break;
        case "unknown_encounter": encounterId = "E-UNKNOWN"; break;
      }
    } else {
      lastValidId = observationId;
    }
    yield [observationId, encounterId, testCode, value, unit, date(day), date(day + delay)];
  }
}

const medications = ["SYN_MED_A", "SYN_MED_B", "SYN_MED_C"];

function* dispenses(plan: GenerationPlan) {
  const baseCount = plan.counts.medication_dispenses - plan.anomalies.overlappingDispenses;
  for (let index = 0; index < plan.counts.medication_dispenses; index++) {
    const overlap = index >= baseCount;
    const base = overlap ? (index - baseCount) % baseCount : index;
    const source = base % plan.counts.source_patients;
    const medication = medications[Math.floor(base / plan.counts.source_patients) % medications.length];
    const round = Math.floor(base / (plan.counts.source_patients * medications.length));
    const offset = base === 0 ? 0 : sample(plan.seed, base, 30, 15);
    const day = dispenseStart + round * 60 + offset + (overlap ? 19 : 0);
    const daysSupply = overlap ? 22
      : base < plan.anomalies.overlappingDispenses ? 30 : 14 + sample(plan.seed, base, 31, 17);
    yield [
      id("M", index), id("SP", source), sourceIdentity(plan, source).facilityId,
      medication, date(day), daysSupply, date(day + sample(plan.seed, index, 32, 7)),
    ];
  }
}

function* appointments(plan: GenerationPlan) {
  const statuses = ["MISSED", "COMPLETED", "SCHEDULED", "CANCELLED"];
  for (let index = 0; index < plan.counts.appointments; index++) {
    const source = index % plan.counts.source_patients;
    const status = statuses[sample(plan.seed, index, 40, statuses.length)];
    const day = status === "SCHEDULED" ? referenceDay + 1 + sample(plan.seed, index, 41, 60)
      : clinicalStart + sample(plan.seed, index, 42, referenceDay - clinicalStart + 1);
    yield [
      id("A", index), id("SP", source), sourceIdentity(plan, source).facilityId, date(day),
      status, status === "COMPLETED" ? date(day) : "",
    ];
  }
}

export function sourceTables(plan: GenerationPlan, rejected: Record<InvalidReason, number>) {
  return [
    ["facilities", columns.facilities.join(","), facilities(plan)],
    ["source_patients", columns.source_patients.join(","), sourcePatients(plan)],
    ["encounters", columns.encounters.join(","), encounters(plan)],
    ["observations", columns.observations.join(","), observations(plan, rejected)],
    ["medication_dispenses", columns.medication_dispenses.join(","), dispenses(plan)],
    ["appointments", columns.appointments.join(","), appointments(plan)],
  ] as const;
}
