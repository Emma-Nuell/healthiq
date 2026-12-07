export const referenceDate = "2026-11-01";
export const medicationCodes = ["SYN_MED_A", "SYN_MED_B", "SYN_MED_C"] as const;

export const observationUnits: Readonly<Record<string, string>> = {
  HBA1C: "%", HIV_VL: "copies/mL", CREAT: "mg/dL", HGB: "g/dL", GLU_FAST: "mg/dL", SYS_BP: "mmHg",
};

// These names are the fixed allowlist used in CSV headers and generated SQL.
export const columns = {
  facilities: ["facility_id", "facility_name", "region", "facility_type"],
  source_patients: ["patient_source_id", "facility_id", "local_patient_id", "first_name", "last_name", "date_of_birth", "sex", "phone_token", "source_created_at"],
  encounters: ["encounter_id", "patient_source_id", "facility_id", "encounter_at", "encounter_type", "received_at"],
  observations: ["observation_id", "encounter_id", "test_code", "value_numeric", "unit", "observed_at", "received_at"],
  medication_dispenses: ["dispense_id", "patient_source_id", "facility_id", "medication_code", "dispense_date", "days_supply", "received_at"],
  appointments: ["appointment_id", "patient_source_id", "facility_id", "scheduled_at", "status", "completed_at"],
} as const;

export type Entity = keyof typeof columns;
export type InputFormat = "csv" | "json";
