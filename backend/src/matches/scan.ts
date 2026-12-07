import { randomUUID } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { audit, requireCurrentPermission } from "../auth/accounts.ts";
import type { Principal } from "../auth/credentials.ts";
import { databaseErrorCode } from "../db/mysql.ts";
import { transaction } from "../db/transaction.ts";
import { HttpProblem } from "../http/problem.ts";
import type { MatchRecord, NameScorer } from "./owner-scorer.ts";

export async function enqueueMatchRun(pool: Pool, actor: Principal, configured: boolean) {
  return transaction(pool, async (connection) => {
    await requireCurrentPermission(connection, actor, "reviewer");
    if (!configured) {
      throw new HttpProblem(503, "MATCH_SCORER_UNCONFIGURED", "Connect the name scorer before running a match scan");
    }
    try {
      const [result] = await connection.execute<ResultSetHeader>(`INSERT INTO match_runs (requested_by, source_cutoff)
        SELECT ?, MAX(patient_source_id) FROM source_patients`, [actor.accountId]);
      await audit(connection, actor.accountId, "match_scan_requested", String(result.insertId), {});
      return result.insertId;
    } catch (error) {
      if (databaseErrorCode(error) === "ER_DUP_ENTRY") {
        throw new HttpProblem(409, "MATCH_RUN_ACTIVE", "A match scan is already queued or running");
      }
      throw error;
    }
  });
}

export async function findMatchRun(pool: Pool, id: number) {
  const [[run]] = await pool.execute<RowDataPacket[]>(`SELECT run_id AS id, status, requested_by AS requestedBy,
    requested_at AS requestedAt, started_at AS startedAt, finished_at AS finishedAt,
    compared, eligible, failure_code AS failureCode FROM match_runs WHERE run_id = ?`, [id]);
  return run;
}

type Run = RowDataPacket & {
  run_id: number; source_cutoff: string | null; last_anchor: string; last_partner: string; claim_token: string;
};

export async function claimMatchRun(pool: Pool) {
  return transaction(pool, async (connection) => {
    const [[run]] = await connection.query<Run[]>(`SELECT run_id, source_cutoff, last_anchor, last_partner
      FROM match_runs WHERE active_slot = 1 AND (status = 'queued' OR lease_until < UTC_TIMESTAMP(6))
      FOR UPDATE SKIP LOCKED`);
    if (!run) return;
    const claim_token = randomUUID();
    await connection.execute(`UPDATE match_runs SET claim_token = ?, status = 'running',
      started_at = COALESCE(started_at, UTC_TIMESTAMP(6)), lease_until = DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 30 SECOND)
      WHERE run_id = ?`, [claim_token, run.run_id]);
    return { ...run, claim_token };
  });
}

type Source = RowDataPacket & MatchRecord & {
  patientId: number; facilityId: string; surname: string | null; birthYear: number | null;
};

const projection = `patient_source_id AS id, patient_id AS patientId,
  facility_id AS facilityId, first_name AS firstName, last_name AS lastName, date_of_birth AS dateOfBirth,
  blocking_surname AS surname, blocking_birth_year AS birthYear, blocking_contact AS contact`;
const batchSize = 100;

async function partners(pool: Pool, anchor: Source, after: string, cutoff: string) {
  const filters = "patient_source_id > ? AND patient_source_id <= ? AND facility_id <> ? AND patient_id <> ?";
  const range = [after, cutoff, anchor.facilityId, anchor.patientId];
  const [rows] = await pool.execute<Source[]>(`SELECT * FROM (
    (SELECT ${projection} FROM source_patients WHERE blocking_surname = ? AND blocking_birth_year = ?
      AND ${filters} ORDER BY patient_source_id LIMIT ${batchSize})
    UNION DISTINCT
    (SELECT ${projection} FROM source_patients WHERE blocking_contact = ?
      AND ${filters} ORDER BY patient_source_id LIMIT ${batchSize})
    ) AS matches ORDER BY id LIMIT ${batchSize}`, [anchor.surname, anchor.birthYear, ...range, anchor.contact, ...range]);
  return rows;
}

function assess(left: Source, right: Source, scorer: NameScorer) {
  const name = scorer(left, right);
  const valid = (["firstName", "lastName"] as const).every((part) => {
    const value = name[`${part}Points`];
    return Number.isFinite(value) && value >= 0 && value <= 20 && (value === 0 || Boolean(left[part]?.trim() && right[part]?.trim()));
  });
  if (!valid || typeof name.exactFullName !== "boolean") throw new Error("Invalid match name evidence");
  const knownBirthDates = Boolean(left.dateOfBirth && right.dateOfBirth);
  const birthDate = !knownBirthDates ? "missing" : left.dateOfBirth === right.dateOfBirth ? "same" : "conflict";
  const birthDatePoints = birthDate === "missing" ? 0 : birthDate === "same" ? 40 : -40;
  const contactMatch = Boolean(left.contact && left.contact === right.contact);
  const contactPoints = contactMatch ? 20 : 0;
  const score = name.firstNamePoints + name.lastNamePoints + birthDatePoints + contactPoints;
  const conflict = birthDate === "conflict" && name.exactFullName && contactMatch
    && [left.firstName, left.lastName, right.firstName, right.lastName].every((value) => Boolean(value?.trim()));
  return { rightId: right.id, score, priority: conflict ? "dob_conflict" : "standard", eligible: score >= 60 || conflict,
    evidence: { name, birthDate, birthDatePoints, contactMatch, contactPoints,
      blocks: { surnameYear: Boolean(left.surname && left.surname === right.surname && left.birthYear === right.birthYear), contact: contactMatch } } };
}

async function persistPage(pool: Pool, run: Run, anchor: Source, page: Source[], scorer: NameScorer) {
  const results = page.map((partner) => assess(anchor, partner, scorer));
  return transaction(pool, async (connection) => {
    const [[claim]] = await connection.execute<RowDataPacket[]>(`SELECT run_id FROM match_runs
      WHERE run_id = ? AND claim_token = ? AND lease_until > UTC_TIMESTAMP(6) FOR UPDATE`, [run.run_id, run.claim_token]);
    if (!claim) return false;
    for (const result of results) {
      if (result.eligible) {
        await connection.execute(`INSERT INTO match_candidates (left_source_id, right_source_id, score, priority, evidence)
          VALUES (?, ?, ?, ?, ?) AS observed ON DUPLICATE KEY UPDATE
          score = IF(status = 'pending', observed.score, match_candidates.score),
          priority = IF(status = 'pending', observed.priority, match_candidates.priority),
          evidence = IF(status = 'pending', observed.evidence, match_candidates.evidence),
          eligible = IF(status = 'pending', TRUE, match_candidates.eligible)`,
        [anchor.id, result.rightId, result.score, result.priority, JSON.stringify(result.evidence)]);
      } else {
        await connection.execute(`UPDATE match_candidates SET eligible = FALSE
          WHERE left_source_id = ? AND right_source_id = ? AND status = 'pending' AND eligible`, [anchor.id, result.rightId]);
      }
    }
    run.last_anchor = anchor.id;
    run.last_partner = page.length === batchSize ? page[page.length - 1].id : "";
    await connection.execute(`UPDATE match_runs SET last_anchor = ?, last_partner = ?, compared = compared + ?,
      eligible = eligible + ?, lease_until = DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 30 SECOND) WHERE run_id = ?`,
    [run.last_anchor, run.last_partner, results.length, results.filter((result) => result.eligible).length, run.run_id]);
    return true;
  });
}

async function finish(pool: Pool, run: Run, failure?: string) {
  const [result] = await pool.execute<ResultSetHeader>(`UPDATE match_runs SET status = ?, failure_code = ?,
    finished_at = UTC_TIMESTAMP(6), claim_token = NULL, lease_until = NULL WHERE run_id = ? AND claim_token = ?`,
  [failure ? "failed" : "succeeded", failure ?? null, run.run_id, run.claim_token]);
  return result.affectedRows > 0;
}

export async function scanMatches(pool: Pool, run: Run, scorer: NameScorer, signal?: AbortSignal) {
  try {
    while (!signal?.aborted && run.source_cutoff) {
      const comparator = run.last_partner ? ">=" : ">";
      const [anchors] = await pool.execute<Source[]>(`SELECT ${projection} FROM source_patients
        WHERE patient_source_id ${comparator} ? AND patient_source_id <= ? ORDER BY patient_source_id LIMIT ${batchSize}`,
      [run.last_anchor, run.source_cutoff]);
      if (!anchors.length) break;
      for (const anchor of anchors) {
        const after = anchor.id === run.last_anchor ? run.last_partner : "";
        const page = await partners(pool, anchor, after || anchor.id, run.source_cutoff);
        if (!await persistPage(pool, run, anchor, page, scorer)) return "claim_lost";
        if (signal?.aborted) return "interrupted";
        if (run.last_partner) break;
      }
    }
    if (signal?.aborted) return "interrupted";
    return await finish(pool, run) ? "succeeded" : "claim_lost";
  } catch (error) {
    const code = databaseErrorCode(error);
    if (["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT", "ECONNRESET", "PROTOCOL_CONNECTION_LOST"].includes(code)) {
      // The expired lease lets a worker retry from the latest committed page.
      return "retry_after_lease";
    }
    return await finish(pool, run, code === "UNKNOWN_DATABASE_ERROR" ? "MATCH_SCAN_FAILED" : code) ? "failed" : "claim_lost";
  }
}
