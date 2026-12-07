import { Router } from "express";
import type { Pool } from "mysql2/promise";
import { currentPrincipal, type AccessControl } from "../auth/access.ts";
import { HttpProblem, positiveInteger, readObject } from "../http/problem.ts";
import { observationUnits } from "../imports/contract.ts";
import { pageLimit } from "../patients/router.ts";
import { acknowledgeAlert, createMonitoringRule, listAlerts, listMonitoringRules } from "./queries.ts";

function positiveUint(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 0xffff_ffff;
}

function readRule(input: unknown) {
  const { name, testCode, operator, threshold, minimumMatches, windowDays } = readObject(input);
  if (typeof name !== "string" || !name.trim() || [...name.trim()].length > 120 ||
    typeof testCode !== "string" || !Object.hasOwn(observationUnits, testCode) ||
    (operator !== ">=" && operator !== "<=") || typeof threshold !== "number" || !Number.isFinite(threshold) ||
    !positiveUint(minimumMatches) || !positiveUint(windowDays)) {
    throw new HttpProblem(400, "INVALID_MONITORING_RULE",
      "Provide a name, supported test code, >= or <= comparison, finite threshold, and positive match and day counts");
  }
  return { name: name.trim(), testCode, operator, threshold, minimumMatches, windowDays } as const;
}

function optionalId(value: unknown) {
  if (value === undefined) return;
  const id = positiveInteger(value);
  if (!id) throw new HttpProblem(400, "INVALID_MONITORING_ID", "Provide a positive ID or paging cursor");
  return id;
}

export function monitoringRouter(pool: Pool, access: AccessControl) {
  const router = Router();
  const signedIn = access.requireRole();
  const reviewer = access.requireRole("reviewer");
  router.get("/monitoring/rules", signedIn, async (req, res) => {
    res.json(await listMonitoringRules(pool, optionalId(req.query.after) ?? 0, pageLimit(req.query.limit)));
  });
  router.post("/monitoring/rules", reviewer, async (req, res) => {
    res.status(201).json(await createMonitoringRule(pool, currentPrincipal(res), readRule(req.body)));
  });
  router.get("/alerts", signedIn, async (req, res) => {
    const status = req.query.status;
    if (status !== undefined && status !== "open" && status !== "acknowledged") {
      throw new HttpProblem(400, "INVALID_ALERT_STATUS", "Use open or acknowledged");
    }
    res.json(await listAlerts(pool, {
      status, patientId: optionalId(req.query.patientId), after: optionalId(req.query.after) ?? 0,
      limit: pageLimit(req.query.limit),
    }));
  });
  router.patch("/alerts/:id", reviewer, async (req, res) => {
    const id = optionalId(req.params.id);
    if (!id || readObject(req.body).status !== "acknowledged") {
      throw new HttpProblem(400, "INVALID_ALERT_ACTION", "Set status to acknowledged");
    }
    res.json(await acknowledgeAlert(pool, currentPrincipal(res), id));
  });
  return router;
}
