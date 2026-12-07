import { randomUUID } from "node:crypto";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { databaseErrorCode } from "../db/mysql.ts";
import { transaction } from "../db/transaction.ts";
import type { Entity, InputFormat } from "./contract.ts";
import type { StoredUpload } from "./storage.ts";

type JobStatus = "queued" | "running" | "succeeded" | "failed";
type JobView = {
  job_id: number;
  source_file_id: number;
  original_filename: string;
  source_identifier: string;
  entity: Entity;
  input_format: InputFormat;
  sha256: string;
  file_bytes: number;
  submitted_by: string;
  status: JobStatus;
  attempt_count: number;
  processed_rows: number;
  inserted_rows: number;
  skipped_rows: number;
  accepted_rows: number;
  rejected_rows: number;
  created_at: string;
  finished_at: string | null;
  error_code: string | null;
  error_message: string | null;
};
type Submission = {
  source: string;
  entity: Entity;
  format: InputFormat;
  filename: string;
  admin: string;
  upload: StoredUpload;
};
export type ClaimedJob = {
  job_id: number;
  source_file_id: number;
  entity: Entity;
  input_format: InputFormat;
  storage_key: string;
  processed_rows: number;
  attempt_count: number;
  token: string;
};
type Candidate = Omit<ClaimedJob, "token"> & RowDataPacket & { status: JobStatus };
export class LostLease extends Error {}

const maxAttempts = 3;
const leaseSql = "DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 30 SECOND)";

export async function submitJob(
  pool: Pool, submission: Submission, authorize?: (connection: PoolConnection) => Promise<void>,
) {
  const { source, entity, format, filename, admin, upload } = submission;
  try {
    return await transaction(pool, async (connection) => {
      if (authorize) await authorize(connection);
      const [file] = await connection.execute<ResultSetHeader>(
        "INSERT INTO source_files (original_filename, content_sha256) VALUES (?, ?)",
        [filename, upload.sha256],
      );
      const [job] = await connection.execute<ResultSetHeader>(`
        INSERT INTO import_jobs
          (source_file_id, source_identifier, entity, input_format, storage_key, file_sha256,
           file_bytes, submitted_by, available_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))
      `, [file.insertId, source, entity, format, upload.key, upload.sha256, upload.bytes, admin]);
      return { id: job.insertId, reused: false };
    });
  } catch (error) {
    if (databaseErrorCode(error) !== "ER_DUP_ENTRY") throw error;
    const [[job]] = await pool.execute<(RowDataPacket & { job_id: number })[]>(`
      SELECT job_id FROM import_jobs
      WHERE source_identifier = ? AND entity = ? AND input_format = ? AND file_sha256 = ?
    `, [source, entity, format, upload.sha256]);
    if (!job) throw error;
    return { id: job.job_id, reused: true };
  }
}

export async function claimJob(pool: Pool): Promise<ClaimedJob | undefined> {
  return transaction(pool, async (connection) => {
    const selection = `
      SELECT job_id, source_file_id, entity, input_format, storage_key, processed_rows, attempt_count, status
      FROM import_jobs
    `;
    const [[expired]] = await connection.query<Candidate[]>(`
      ${selection}
      WHERE status = 'running' AND lease_until <= UTC_TIMESTAMP(6)
      ORDER BY lease_until, job_id LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    if (expired) {
      await connection.execute(`
        UPDATE import_attempts SET outcome = 'interrupted', finished_at = UTC_TIMESTAMP(6),
          error_code = 'LEASE_EXPIRED' WHERE job_id = ? AND attempt_number = ?
      `, [expired.job_id, expired.attempt_count]);
      if (expired.attempt_count >= maxAttempts) {
        await connection.execute(`
          UPDATE import_jobs SET status = 'failed', error_code = 'LEASE_EXPIRED', error_message = 'Worker lease expired',
            claim_token = NULL, lease_until = NULL, finished_at = UTC_TIMESTAMP(6) WHERE job_id = ?
        `, [expired.job_id]);
        return;
      }
    }
    const job = expired ?? (await connection.query<Candidate[]>(`
      ${selection}
      WHERE status = 'queued' AND available_at <= UTC_TIMESTAMP(6)
      ORDER BY available_at, job_id LIMIT 1 FOR UPDATE SKIP LOCKED
    `))[0][0];
    if (!job) return;

    const token = randomUUID();
    const attempt = job.attempt_count + 1;
    await connection.execute(`
      UPDATE import_jobs SET status = 'running', claim_token = ?, lease_until = ${leaseSql},
        attempt_count = ?, error_code = NULL, error_message = NULL WHERE job_id = ?
    `, [token, attempt, job.job_id]);
    await connection.execute(`
      INSERT INTO import_attempts (job_id, attempt_number, started_at) VALUES (?, ?, UTC_TIMESTAMP(6))
    `, [job.job_id, attempt]);
    return { ...job, token, attempt_count: attempt };
  });
}

export async function lockClaim(connection: PoolConnection, job: ClaimedJob): Promise<number> {
  const [[current]] = await connection.execute<(RowDataPacket & { processed_rows: number })[]>(`
    SELECT processed_rows FROM import_jobs
    WHERE job_id = ? AND claim_token = ? AND status = 'running' AND lease_until > UTC_TIMESTAMP(6)
    FOR UPDATE
  `, [job.job_id, job.token]);
  if (!current) throw new LostLease("Worker no longer owns the import");
  return current.processed_rows;
}

export async function renewClaim(pool: Pool, job: ClaimedJob): Promise<void> {
  const [result] = await pool.execute<ResultSetHeader>(`
    UPDATE import_jobs SET lease_until = ${leaseSql}
    WHERE job_id = ? AND claim_token = ? AND status = 'running' AND lease_until > UTC_TIMESTAMP(6)
  `, [job.job_id, job.token]);
  if (result.affectedRows !== 1) throw new LostLease("Worker could not renew the import lease");
}

export async function incrementProgress(
  connection: PoolConnection, job: ClaimedJob, processedRows: number,
  inserted: number, skipped: number, rejected: number,
) {
  await connection.execute(`
    UPDATE import_jobs SET processed_rows = ?, inserted_rows = inserted_rows + ?,
      skipped_rows = skipped_rows + ?, rejected_rows = rejected_rows + ?, lease_until = ${leaseSql}
    WHERE job_id = ?
  `, [processedRows, inserted, skipped, rejected, job.job_id]);
}

export async function finishJob(pool: Pool, job: ClaimedJob, failure?: { code: string; message: string; retryable: boolean }) {
  const retry = failure?.retryable && job.attempt_count < maxAttempts;
  const status: JobStatus = failure ? (retry ? "queued" : "failed") : "succeeded";
  await transaction(pool, async (connection) => {
    await lockClaim(connection, job);
    await connection.execute(`
      UPDATE import_jobs SET status = ?, error_code = ?, error_message = ?, claim_token = NULL, lease_until = NULL,
        available_at = DATE_ADD(UTC_TIMESTAMP(6), INTERVAL ? SECOND),
        finished_at = IF(? = 'queued', NULL, UTC_TIMESTAMP(6)) WHERE job_id = ?
    `, [status, failure?.code ?? null, failure?.message ?? null,
      retry ? 5 * 2 ** (job.attempt_count - 1) : 0, status, job.job_id]);
    await connection.execute(`
      UPDATE import_attempts SET outcome = ?, error_code = ?, finished_at = UTC_TIMESTAMP(6)
      WHERE job_id = ? AND attempt_number = ?
    `, [retry ? "retry" : status, failure?.code ?? null, job.job_id, job.attempt_count]);
  });
  return status;
}

export async function findJob(pool: Pool, id: number): Promise<(JobView & { attempts: RowDataPacket[] }) | undefined> {
  const [[job]] = await pool.execute<(RowDataPacket & JobView)[]>(`
    SELECT j.job_id, j.source_file_id, f.original_filename, j.source_identifier, j.entity, j.input_format,
      LOWER(HEX(j.file_sha256)) AS sha256, j.file_bytes, j.submitted_by, j.status, j.attempt_count,
      j.processed_rows, j.inserted_rows, j.skipped_rows, j.inserted_rows + j.skipped_rows AS accepted_rows,
      j.rejected_rows, j.created_at, j.finished_at, j.error_code, j.error_message
    FROM import_jobs AS j JOIN source_files AS f ON f.source_file_id = j.source_file_id
    WHERE j.job_id = ?
  `, [id]);
  if (!job) return;
  const [attempts] = await pool.execute<RowDataPacket[]>(`
    SELECT attempt_number, started_at, finished_at, outcome, error_code
    FROM import_attempts WHERE job_id = ? ORDER BY attempt_number
  `, [id]);
  return { ...job, attempts };
}

export async function importErrors(pool: Pool, id: number, after: number, limit: number) {
  const [records] = await pool.execute<RowDataPacket[]>(`
    SELECT record_ordinal, source_record_id, error_code, message
    FROM import_errors WHERE job_id = ? AND record_ordinal > ?
    ORDER BY record_ordinal LIMIT ?
  `, [id, after, limit + 1]);
  const items = records.slice(0, limit);
  return { items, next_after: records.length > limit ? items.at(-1)?.record_ordinal : null };
}
