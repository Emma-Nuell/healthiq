import { setTimeout } from "node:timers/promises";
import { loadEnvironment, readDatabaseConfig, readImportConfig } from "../config/env.ts";
import { createDatabasePool, databaseErrorCode } from "../db/mysql.ts";
import { claimJob } from "./jobs.ts";
import { processJob } from "./process-job.ts";
import { localUploadStore } from "./storage.ts";

async function main() {
  const args = process.argv.slice(2);
  const once = args.length === 1 && args[0] === "--once";
  if (args.length > 0 && !once) throw new Error("Usage: npm run worker:imports -- [--once]");

  const env = loadEnvironment();
  const settings = readImportConfig(env);
  const pool = createDatabasePool(readDatabaseConfig(env));
  const store = localUploadStore(settings.directory, settings.maxBytes);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.info("HealthIQ import worker running");
  try {
    while (!controller.signal.aborted) {
      try {
        const job = await claimJob(pool);
        if (job) {
          const status = await processJob(pool, store, job, controller.signal);
          console.info({ event: "import_attempt", jobId: job.job_id, attempt: job.attempt_count, status });
          if (!once) continue;
          if (status !== "succeeded") process.exitCode = 1;
        }
      } catch (cause) {
        if (once) throw cause;
        console.error({ event: "worker_poll_failed", code: databaseErrorCode(cause) });
      }
      if (once) break;
      try {
        await setTimeout(750, undefined, { signal: controller.signal });
      } catch (cause) {
        if (!controller.signal.aborted) throw cause;
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Import worker failed");
  process.exitCode = 1;
});
