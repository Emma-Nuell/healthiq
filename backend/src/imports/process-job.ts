import type { Pool } from "mysql2/promise";
import { databaseErrorCode } from "../db/mysql.ts";
import { finishJob, LostLease, renewClaim } from "./jobs.ts";
import type { ClaimedJob } from "./jobs.ts";
import { InputSyntaxError, readRecords } from "./read-records.ts";
import type { UploadStore } from "./storage.ts";
import { validateRecord } from "./validate.ts";
import type { CheckedRecord } from "./validate.ts";
import { writeBatch } from "./write-batch.ts";

export async function processJob(pool: Pool, store: UploadStore, job: ClaimedJob, signal?: AbortSignal) {
  const batchSize = 500;
  let batch: CheckedRecord[] = [];
  let last = 0;
  let renewAt = performance.now() + 10_000;
  try {
    const source = await store.open(job.storage_key);
    for await (const record of readRecords(source, job.input_format, job.entity)) {
      if (signal?.aborted) return "interrupted";
      if (performance.now() > renewAt) {
        await renewClaim(pool, job);
        renewAt = performance.now() + 10_000;
      }
      last = record.ordinal;
      if (record.ordinal <= job.processed_rows) continue;
      batch.push(validateRecord(job.entity, record));
      if (batch.length === batchSize) {
        await writeBatch(pool, job, batch);
        batch = [];
        renewAt = performance.now() + 10_000;
      }
    }
    if (signal?.aborted) return "interrupted";
    if (last < job.processed_rows) throw new InputSyntaxError("Saved file ends before the committed checkpoint");
    await writeBatch(pool, job, batch);
    return await finishJob(pool, job);
  } catch (error) {
    if (error instanceof LostLease) return "interrupted";
    const failure = error instanceof InputSyntaxError
      ? { code: "INVALID_SOURCE_SYNTAX", message: error.message, retryable: false }
      : { code: databaseErrorCode(error), message: "Import attempt failed during processing", retryable: true };
    try {
      return await finishJob(pool, job, failure);
    } catch (finishError) {
      if (finishError instanceof LostLease) return "interrupted";
      throw finishError;
    }
  }
}
