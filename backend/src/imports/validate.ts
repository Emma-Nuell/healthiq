import { columns, medicationCodes, observationUnits, referenceDate } from "./contract.ts";
import type { Entity } from "./contract.ts";
import type { InputRecord } from "./read-records.ts";

export type Field = string | number | null;
export type RejectedRecord = { ok: false; ordinal: number; id: string | null; code: string; message: string };
export type ValidRecord = { ok: true; ordinal: number; id: string; fields: Record<string, Field> };
export type CheckedRecord = ValidRecord | RejectedRecord;

class FieldError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const textLimits: Readonly<Record<string, number>> = {
  facility_name: 255, region: 128, local_patient_id: 128, first_name: 255, last_name: 255,
  sex: 32, phone_token: 128, test_code: 32, unit: 32, medication_code: 32, status: 16,
};
const optionalText = new Set(["first_name", "last_name", "sex", "phone_token"]);
const optionalDates = new Set(["date_of_birth", "source_created_at", "received_at", "completed_at"]);
const requiredDates = new Set(["encounter_at", "observed_at", "dispense_date", "scheduled_at"]);

function readField(name: string, input: unknown): Field {
  if (requiredDates.has(name) || optionalDates.has(name)) {
    if (optionalDates.has(name) && (input === "" || input == null)) return null;
    if (typeof input !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(input)) {
      throw new FieldError("INVALID_DATE", `${name} must be a calendar date in YYYY-MM-DD form`);
    }
    const date = new Date(`${input}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input) {
      throw new FieldError("INVALID_DATE", `${name} must be a valid calendar date`);
    }
    return input;
  }

  if (name === "value_numeric" || name === "days_supply") {
    if (input == null || (typeof input === "string" && !input.trim())) {
      throw new FieldError("MISSING_NUMERIC_VALUE", `${name} is required`);
    }
    const numeric = typeof input === "number" ? input
      : typeof input === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input.trim())
        ? Number(input) : NaN;
    if (!Number.isFinite(numeric)) throw new FieldError("INVALID_NUMERIC_VALUE", `${name} must be a finite number`);
    if (name === "days_supply" && (!Number.isInteger(numeric) || numeric < 1 || numeric > 0xffff_ffff)) {
      throw new FieldError("INVALID_DAYS_SUPPLY", "days_supply must be a positive unsigned integer");
    }
    return numeric;
  }

  if (optionalText.has(name) && input == null) return null;
  const limit = textLimits[name] ?? 64;
  if (typeof input !== "string" || (!optionalText.has(name) && !input.trim()) || [...input].length > limit) {
    throw new FieldError("INVALID_TEXT", `${name} must contain valid text within ${limit} characters`);
  }
  return input;
}

export function validateRecord(entity: Entity, record: InputRecord): CheckedRecord {
  const { ordinal, value } = record;
  let id: string | null = null;
  try {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new FieldError("INVALID_RECORD", "Each record must be an object");
    }
    const raw = value as Record<string, unknown>;
    const allowed: readonly string[] = columns[entity];
    const sourceId = raw[allowed[0]];
    if (typeof sourceId === "string" && sourceId.trim() && [...sourceId].length <= 64) id = sourceId;
    if (record.wrongColumnCount) throw new FieldError("CSV_COLUMN_COUNT", "Record has the wrong number of fields");
    if (Object.keys(raw).some((name) => !allowed.includes(name))) {
      throw new FieldError("UNKNOWN_FIELDS", "Record has fields outside the source contract");
    }
    const fields = Object.fromEntries(allowed.map((name) => [name, readField(name, raw[name])]));
    if (entity === "observations") {
      const code = String(fields.test_code);
      if (!Object.hasOwn(observationUnits, code)) throw new FieldError("UNKNOWN_TEST_CODE", "Unknown observation test code");
      if (fields.unit !== observationUnits[code]) throw new FieldError("UNIT_NOT_ALLOWED_FOR_CODE", "Unit does not match the test code");
      if (String(fields.observed_at) > referenceDate) throw new FieldError("FUTURE_OBSERVATION", "Observation is later than the benchmark reference date");
    }
    if (entity === "appointments") {
      if (!["MISSED", "COMPLETED", "SCHEDULED", "CANCELLED"].includes(String(fields.status))) {
        throw new FieldError("INVALID_APPOINTMENT_STATUS", "Unknown appointment status");
      }
      if (fields.completed_at !== null && fields.status !== "COMPLETED") {
        throw new FieldError("INVALID_APPOINTMENT_COMPLETION", "Only a completed appointment can have a completion date");
      }
    }
    if (entity === "medication_dispenses" && !medicationCodes.some((code) => code === fields.medication_code)) {
      throw new FieldError("UNKNOWN_MEDICATION_CODE", "Unknown synthetic medication code");
    }
    return { ok: true, ordinal, id: String(fields[allowed[0]]), fields };
  } catch (error) {
    if (!(error instanceof FieldError)) throw error;
    return { ok: false, ordinal, id, code: error.code, message: error.message };
  }
}
