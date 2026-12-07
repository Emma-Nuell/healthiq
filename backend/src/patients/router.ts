import { Router } from "express";
import type { Pool } from "mysql2/promise";
import type { AccessControl } from "../auth/access.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { patientMedicationCoverage } from "../coverage/queries.ts";
import { HttpProblem, positiveInteger } from "../http/problem.ts";
import { medicationCodes } from "../imports/contract.ts";
import { eventTypes, patientTimeline, searchPatients } from "./queries.ts";
import type { TimelineCursor } from "./queries.ts";

export function pageLimit(value: unknown): number {
  const limit = value === undefined ? 50 : positiveInteger(value);
  if (!limit || limit > 100) throw new HttpProblem(400, "INVALID_LIMIT", "Use a page size from 1 to 100");
  return limit;
}

function filter(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string" || !value.trim() || [...value.trim()].length > max) {
    throw new HttpProblem(400, "INVALID_FILTER", `Provide a valid ${field}`);
  }
  return value.trim();
}

function cursorFrom(value: unknown): TimelineCursor | undefined {
  if (value === undefined) return;
  if (typeof value === "string" && /^[\w-]{1,512}$/.test(value)) {
    try {
      const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as TimelineCursor;
      if (Number.isSafeInteger(cursor.patient) && cursor.patient > 0 && eventTypes.includes(cursor.eventType)
        && typeof cursor.eventDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cursor.eventDate)
        && new Date(`${cursor.eventDate}T00:00:00Z`).toISOString().slice(0, 10) === cursor.eventDate
        && typeof cursor.eventId === "string" && [...cursor.eventId].length > 0 && [...cursor.eventId].length <= 64) return cursor;
    } catch {
      // Invalid JSON and unrepresentable dates both produce the same client error.
    }
  }
  throw new HttpProblem(400, "INVALID_CURSOR", "Provide the cursor from the previous timeline page");
}

export function patientRouter(pool: Pool, access: AccessControl) {
  const router = Router();
  router.get("/patients", access.requireRole(), async (req, res) => {
    const id = positiveInteger(req.query.id);
    const after = req.query.after === undefined ? 0 : positiveInteger(req.query.after);
    if ((req.query.id !== undefined && !id) || after === undefined) {
      throw new HttpProblem(400, "INVALID_PATIENT_ID", "Provide a positive numeric HealthIQ ID or cursor");
    }
    res.json(await searchPatients(pool, {
      id, after, limit: pageLimit(req.query.limit),
      name: filter(req.query.name, "name", 255), facilityId: filter(req.query.facilityId, "facility ID", 64),
    }));
  });
  router.get("/patients/:id/timeline", access.requireRole(), async (req, res) => {
    const id = positiveInteger(req.params.id);
    if (!id) throw new HttpProblem(400, "INVALID_PATIENT_ID", "Provide a positive numeric HealthIQ ID");
    const result = await patientTimeline(pool, id, pageLimit(req.query.limit), cursorFrom(req.query.cursor));
    if (!result) throw new HttpProblem(404, "PATIENT_NOT_FOUND", "Patient does not exist");
    if ("stale" in result) throw new HttpProblem(409, "TIMELINE_CHANGED", "Start again from the first timeline page");
    res.json(result);
  });
  router.get("/patients/:id/medication-coverage", access.requireRole(), async (req, res) => {
    const id = positiveInteger(req.params.id);
    if (!id) throw new HttpProblem(400, "INVALID_PATIENT_ID", "Provide a positive numeric HealthIQ ID");
    const { start, end } = req.query;
    if (!isCalendarDate(start) || !isCalendarDate(end) || start > end) {
      throw new HttpProblem(400, "INVALID_COVERAGE_WINDOW", "Provide start and end dates in YYYY-MM-DD order");
    }
    const medicationCode = medicationCodes.find((code) => code === req.query.medicationCode);
    if (!medicationCode) throw new HttpProblem(400, "INVALID_MEDICATION_CODE", "Provide a supported medicationCode");
    const result = await patientMedicationCoverage(pool, id, medicationCode, { start, end });
    if (!result) throw new HttpProblem(404, "PATIENT_NOT_FOUND", "Patient does not exist");
    res.json(result);
  });
  return router;
}
