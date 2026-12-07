export const profiles = {
  fixture: { facilities: 3, source_patients: 100, encounters: 200, observations: 600, medication_dispenses: 100, appointments: 100 },
  development: { facilities: 30, source_patients: 1_000, encounters: 8_000, observations: 32_000, medication_dispenses: 4_000, appointments: 2_800 },
  full: { facilities: 30, source_patients: 250_000, encounters: 2_000_000, observations: 8_000_000, medication_dispenses: 1_000_000, appointments: 700_000 },
};

export type Profile = keyof typeof profiles;

const defaultRates = {
  duplicates: 0.05,
  missingContact: 0.10,
  demographicConflicts: 0.03,
  lateObservations: 0.10,
  overlappingDispenses: 0.15,
  invalidObservations: 0.02,
};

export type Rates = typeof defaultRates;

export function createPlan(profile: Profile, seed: number, overrides: Partial<Rates> = {}) {
  if (!Object.hasOwn(profiles, profile)) throw new Error(`Unknown profile: ${profile}`);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
    throw new Error("The seed must be an unsigned 32-bit integer");
  }

  const counts = profiles[profile];
  const rates = {
    ...defaultRates,
    ...overrides,
    demographicConflicts: overrides.demographicConflicts
      ?? Math.min(defaultRates.demographicConflicts, overrides.duplicates ?? defaultRates.duplicates),
  };
  for (const [name, rate] of Object.entries(rates)) {
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
      throw new Error(`The ${name} rate must be between 0 and 1`);
    }
  }

  const anomalies = {
    duplicates: Math.round(counts.source_patients * rates.duplicates),
    missingContact: Math.round(counts.source_patients * rates.missingContact),
    demographicConflicts: Math.round(counts.source_patients * rates.demographicConflicts),
    lateObservations: Math.round(counts.observations * rates.lateObservations),
    overlappingDispenses: Math.round(counts.medication_dispenses * rates.overlappingDispenses),
    invalidObservations: Math.round(counts.observations * rates.invalidObservations),
  };
  if (anomalies.demographicConflicts > anomalies.duplicates) {
    throw new Error("Demographic conflicts require enough duplicate patient rows");
  }
  if (anomalies.duplicates >= counts.source_patients) {
    throw new Error("Keep at least one original patient row to generate aliases");
  }
  if (anomalies.overlappingDispenses >= counts.medication_dispenses) {
    throw new Error("Keep at least one base dispense for overlaps");
  }
  if (anomalies.invalidObservations >= counts.observations) {
    throw new Error("Keep at least one valid observation to generate duplicate observation IDs");
  }

  return { profile, seed, counts, rates, anomalies, people: counts.source_patients - anomalies.duplicates };
}

export type GenerationPlan = ReturnType<typeof createPlan>;
