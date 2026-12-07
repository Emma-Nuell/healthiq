import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { audit, requireCurrentPermission } from "../auth/accounts.ts";
import type { Principal } from "../auth/credentials.ts";
import { databaseErrorCode } from "../db/mysql.ts";
import { transaction } from "../db/transaction.ts";
import { enqueuePatients } from "../refresh/queue.ts";
import { HttpProblem } from "../http/problem.ts";

export const reviewStates = ["pending", "confirmed", "rejected"] as const;
export type ReviewState = (typeof reviewStates)[number];
type Ranked = RowDataPacket & {
  id: number;
  priority: "standard" | "dob_conflict";
  score: string;
};
export type ReviewCursor = { id: number; rank: number; score: string };

export async function listCandidates(
  pool: Pool,
  status: ReviewState,
  limit: number,
  cursor?: ReviewCursor,
) {
  const position = cursor
    ? `AND ((m.priority + 0) > ? OR ((m.priority + 0) = ? AND
    (m.score < ? OR (m.score = ? AND m.candidate_id > ?))))`
    : "";
  const parameters = cursor
    ? [cursor.rank, cursor.rank, cursor.score, cursor.score, cursor.id]
    : [];
  const [rows] = await pool.execute<Ranked[]>(
    `SELECT m.candidate_id AS id,
      m.priority, m.score, m.evidence, m.status, m.reviewed_by AS reviewedBy,
      m.reviewed_at AS reviewedAt, m.review_reason AS reason,
      JSON_OBJECT('id', l.patient_source_id, 'facilityId', l.facility_id, 'facilityName', fl.facility_name,
        'patientId', l.patient_id, 'firstName', l.first_name, 'lastName', l.last_name, 'dateOfBirth', l.date_of_birth) AS leftPatient,
      JSON_OBJECT('id', r.patient_source_id, 'facilityId', r.facility_id, 'facilityName', fr.facility_name,
        'patientId', r.patient_id, 'firstName', r.first_name, 'lastName', r.last_name, 'dateOfBirth', r.date_of_birth) AS rightPatient
    FROM match_candidates m JOIN source_patients l ON l.patient_source_id = m.left_source_id
      JOIN source_patients r ON r.patient_source_id = m.right_source_id
      JOIN facilities fl ON fl.facility_id = l.facility_id JOIN facilities fr ON fr.facility_id = r.facility_id
    WHERE m.status = ? ${status === "pending" ? "AND m.eligible AND l.patient_id <> r.patient_id" : ""}
      ${position}
    ORDER BY m.priority, m.score DESC, m.candidate_id LIMIT ?`,
    [status, ...parameters, String(limit + 1)],
  );
  const next = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    items: rows
      .slice(0, limit)
      .map((item) => ({ ...item, score: Number(item.score) })),
    nextCursor: next
      ? `${next.priority === "standard" ? 1 : 2}:${next.score}:${next.id}`
      : null,
  };
}

type Candidate = RowDataPacket & {
  left_source_id: string;
  right_source_id: string;
  status: ReviewState;
  eligible: number;
};
type Link = RowDataPacket & {
  patient_id: number;
  merged_into_patient_id: number | null;
};

async function mergePatients(connection: PoolConnection, match: Candidate) {
  const pair = [match.left_source_id, match.right_source_id];
  const [sources] = await connection.execute<Link[]>(
    `SELECT patient_id FROM source_patients
    WHERE patient_source_id IN (?, ?) ORDER BY patient_source_id`,
    pair,
  );
  const ids = sources.map((row) => row.patient_id).sort((a, b) => a - b);
  const [survivor, absorbed] = ids;
  if (survivor === absorbed)
    throw new HttpProblem(
      409,
      "PATIENTS_ALREADY_LINKED",
      "These facility records already belong to the same patient",
    );
  const [active] = await connection.execute<Link[]>(
    `SELECT patient_id, merged_into_patient_id
    FROM patients WHERE patient_id IN (?, ?) ORDER BY patient_id FOR UPDATE`,
    ids,
  );
  if (
    active.length !== 2 ||
    active.some((row) => row.merged_into_patient_id !== null)
  ) {
    throw new HttpProblem(
      409,
      "PATIENT_LINKS_CHANGED",
      "Refresh the candidate before retrying the review",
    );
  }
  // All identity writers lock the active patients before changing links. Earlier IDs
  // are moved along with source links so resolution stays a single hop.
  await connection.execute(
    "UPDATE source_patients SET patient_id = ? WHERE patient_id = ?",
    [survivor, absorbed],
  );
  await connection.execute(
    `UPDATE patients SET merged_into_patient_id = ?
    WHERE merged_into_patient_id = ? OR patient_id = ?`,
    [survivor, absorbed, absorbed],
  );
  await enqueuePatients(connection, [survivor, absorbed]);
  return { survivor, absorbed };
}

export async function reviewCandidate(
  pool: Pool,
  actor: Principal,
  id: number,
  decision: "confirm" | "reject",
  reason: string,
) {
  try {
    return await transaction(pool, async (connection) => {
      await requireCurrentPermission(connection, actor, "reviewer");
      const [[match]] = await connection.execute<Candidate[]>(
        `SELECT left_source_id, right_source_id, status, eligible
        FROM match_candidates WHERE candidate_id = ? FOR UPDATE`,
        [id],
      );
      if (!match)
        throw new HttpProblem(
          404,
          "MATCH_NOT_FOUND",
          "Candidate does not exist",
        );
      if (match.status !== "pending" || !match.eligible) {
        throw new HttpProblem(
          409,
          "MATCH_UNAVAILABLE",
          "This candidate is no longer pending review",
        );
      }
      const merge =
        decision === "confirm" ? await mergePatients(connection, match) : null;
      const status = decision === "confirm" ? "confirmed" : "rejected";
      await connection.execute(
        `UPDATE match_candidates SET status = ?, reviewed_by = ?,
        reviewed_at = UTC_TIMESTAMP(6), review_reason = ? WHERE candidate_id = ?`,
        [status, actor.accountId, reason, id],
      );
      await audit(connection, actor.accountId, `match_${status}`, String(id), {
        leftSourceId: match.left_source_id,
        rightSourceId: match.right_source_id,
        reason,
        merge,
      });
      const [[reviewed]] = await connection.execute<RowDataPacket[]>(
        `SELECT reviewed_at AS reviewedAt
        FROM match_candidates WHERE candidate_id = ?`,
        [id],
      );
      return {
        id,
        status,
        reviewedBy: actor.accountId,
        reviewedAt: reviewed.reviewedAt,
        reason,
        merge,
      };
    });
  } catch (error) {
    if (
      ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(
        databaseErrorCode(error),
      )
    ) {
      throw new HttpProblem(
        409,
        "REVIEW_RETRY",
        "A concurrent update interrupted the review. Refresh and retry",
      );
    }
    throw error;
  }
}
