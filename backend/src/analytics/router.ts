import { Router } from "express";
import type { Pool } from "mysql2/promise";
import type { AccessControl } from "../auth/access.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { HttpProblem } from "../http/problem.ts";
import { referenceDate } from "../imports/contract.ts";
import { pageLimit } from "../patients/router.ts";
import { refreshStatus } from "../refresh/queue.ts";
import { analyticsTrends, facilityAnalytics } from "./queries.ts";

function filterText(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "string" || !value.trim() || [...value].length > 64) {
    throw new HttpProblem(400, "INVALID_ANALYTICS_FILTER", "Provide a valid facility ID or page cursor");
  }
  return value;
}

function filters(query: Record<string, unknown>) {
  const end = query.end ?? referenceDate;
  if (!isCalendarDate(end) || end > referenceDate) {
    throw new HttpProblem(400, "INVALID_ANALYTICS_WINDOW", "Provide an end date on or before the benchmark reference date");
  }
  const start = query.start ?? new Date(Math.max(
    Date.parse("1000-01-01"), Date.parse(end) - 29 * 86_400_000,
  )).toISOString().slice(0, 10);
  if (!isCalendarDate(start) || start > end) {
    throw new HttpProblem(400, "INVALID_ANALYTICS_WINDOW", "Provide a start date on or before the end date");
  }
  return { start, end, facilityId: filterText(query.facilityId), limit: pageLimit(query.limit) };
}

export function analyticsRouter(pool: Pool, access: AccessControl) {
  const router = Router();
  const signedIn = access.requireRole();
  router.get("/analytics/facilities", signedIn, async (req, res) => {
    const result = await facilityAnalytics(pool, { ...filters(req.query), after: filterText(req.query.after) ?? "" });
    res.json(result);
  });
  router.get("/analytics/trends", signedIn, async (req, res) => {
    const after = req.query.after;
    if (after !== undefined && !isCalendarDate(after)) {
      throw new HttpProblem(400, "INVALID_ANALYTICS_CURSOR", "Use the date from the previous trend page");
    }
    res.json(await analyticsTrends(pool, { ...filters(req.query), after: after ?? "" }));
  });
  router.get("/analytics/refresh-status", signedIn, async (_req, res) => {
    res.json(await refreshStatus(pool));
  });
  return router;
}
