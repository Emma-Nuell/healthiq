import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import type { Pool } from "mysql2/promise";
import { currentPrincipal, type AccessControl } from "../auth/access.ts";
import { HttpProblem, positiveInteger, readObject } from "../http/problem.ts";
import { pageLimit } from "../patients/router.ts";
import { cohortRows, executeCohort, findCohortRun, findDefinition } from "./queries.ts";
import { readCohortExpression } from "./validate-expression.ts";

function invalidRequest(message: string): never {
  throw new HttpProblem(400, "INVALID_COHORT_REQUEST", message);
}

function executionInput(input: unknown) {
  const body = readObject(input);
  if (body.definitionId !== undefined) {
    const { definitionId } = body;
    if (typeof definitionId !== "number" || !Number.isSafeInteger(definitionId) || definitionId <= 0
      || body.name !== undefined || body.expression !== undefined) {
      invalidRequest("Provide a definition ID by itself to rerun a saved definition");
    }
    return { definitionId };
  }
  const name = body.name === undefined ? "Cohort" : body.name;
  if (typeof name !== "string" || !name.trim() || [...name.trim()].length > 120) {
    invalidRequest("Provide a cohort name of 1 to 120 characters");
  }
  return { name: name.trim(), expression: readCohortExpression(body.expression) };
}

function requestedId(value: unknown) {
  return positiveInteger(value) ?? invalidRequest("Provide a positive cohort ID");
}

function csvCell(value: string | number | null) {
  if (value === null) return "";
  const text = String(value);
  const safe = typeof value === "string" && /^(?:\s*[=+\-@]|[\t\r\n])/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

async function* csvRows(pool: Pool, id: number) {
  yield "patient_id,first_name,last_name,date_of_birth\r\n";
  const batchSize = 500;
  let after = 0;
  for (;;) {
    const rows = await cohortRows(pool, id, after, batchSize);
    for (const row of rows) {
      yield [row.patientId, row.firstName, row.lastName, row.dateOfBirth].map(csvCell).join(",") + "\r\n";
      after = row.patientId;
    }
    if (rows.length < batchSize) return;
  }
}

export function cohortRouter(pool: Pool, access: AccessControl) {
  const router = Router();
  const signedIn = access.requireRole();
  router.post("/cohorts/execute", signedIn, async (req, res) => {
    const run = await executeCohort(pool, currentPrincipal(res), executionInput(req.body));
    res.status(201).location(`/api/cohorts/${run.id}/results`).json(run);
  });
  router.get("/cohorts/definitions/:id", signedIn, async (req, res) => {
    res.json(await findDefinition(pool, currentPrincipal(res).accountId, requestedId(req.params.id)));
  });
  router.get("/cohorts/:id/results", signedIn, async (req, res) => {
    const id = requestedId(req.params.id);
    const after = req.query.after === undefined ? 0 : positiveInteger(req.query.after);
    if (after === undefined) invalidRequest("Use the nextCursor from the previous page");
    const limit = pageLimit(req.query.limit);
    const run = await findCohortRun(pool, currentPrincipal(res).accountId, id);
    const rows = await cohortRows(pool, id, after, limit + 1);
    const items = rows.slice(0, limit);
    res.json({ ...run, items, nextCursor: rows.length > limit ? items.at(-1)?.patientId ?? null : null });
  });
  router.get("/cohorts/:id/export", signedIn, async (req, res) => {
    const id = requestedId(req.params.id);
    await findCohortRun(pool, currentPrincipal(res).accountId, id);
    res.attachment(`cohort-${id}.csv`);
    await pipeline(Readable.from(csvRows(pool, id)), res);
  });
  return router;
}
