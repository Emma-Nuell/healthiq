import { Router } from "express";
import type { Pool } from "mysql2/promise";
import { currentPrincipal } from "../auth/access.ts";
import type { AccessControl } from "../auth/access.ts";
import { HttpProblem, positiveInteger, readObject } from "../http/problem.ts";
import { pageLimit } from "../patients/router.ts";
import { listCandidates, reviewCandidate, reviewStates } from "./review.ts";
import type { ReviewState } from "./review.ts";
import { enqueueMatchRun, findMatchRun } from "./scan.ts";

export function matchRouter(pool: Pool, access: AccessControl, scorerConfigured: boolean) {
  const router = Router();
  const reviewer = access.requireRole("reviewer");
  const signedIn = access.requireRole();

  router.get("/patients/match-candidates", reviewer, async (req, res) => {
    const status = req.query.status ?? "pending";
    if (!reviewStates.includes(status as ReviewState)) {
      throw new HttpProblem(400, "INVALID_MATCH_STATUS", "Use pending, confirmed, or rejected");
    }
    const raw = req.query.cursor;
    const match = typeof raw === "string" ? /^([12]):(-?\d{1,3}\.\d{3}):([1-9]\d*)$/.exec(raw) : null;
    const id = positiveInteger(match?.[3]);
    if (raw !== undefined && !id) throw new HttpProblem(400, "INVALID_CURSOR", "Use the previous match page cursor");
    const cursor = match && id ? { id, rank: Number(match[1]), score: match[2] } : undefined;
    res.json(await listCandidates(pool, status as ReviewState, pageLimit(req.query.limit), cursor));
  });
  router.patch("/patients/match-candidates/:id", signedIn, async (req, res) => {
    const id = positiveInteger(req.params.id);
    const { decision, reason } = readObject(req.body);
    if (!id || (decision !== "confirm" && decision !== "reject") || typeof reason !== "string"
      || !reason.trim() || [...reason.trim()].length > 1000) {
      throw new HttpProblem(400, "INVALID_REVIEW", "Choose confirm or reject and provide a reason of 1 to 1000 characters");
    }
    res.json(await reviewCandidate(pool, currentPrincipal(res), id, decision, reason.trim()));
  });
  router.post("/patients/match-runs", signedIn, async (_req, res) => {
    const id = await enqueueMatchRun(pool, currentPrincipal(res), scorerConfigured);
    res.location(`/api/patients/match-runs/${id}`).status(202).json({ id });
  });
  router.get("/patients/match-runs/:id", reviewer, async (req, res) => {
    const id = positiveInteger(req.params.id);
    if (!id) throw new HttpProblem(400, "INVALID_RUN_ID", "Provide a positive match run ID");
    const run = await findMatchRun(pool, id);
    if (!run) throw new HttpProblem(404, "MATCH_RUN_NOT_FOUND", "Match run does not exist");
    res.json(run);
  });
  return router;
}
