import { setTimeout } from "node:timers/promises";
import { loadEnvironment, readDatabaseConfig } from "../config/env.ts";
import { createDatabasePool, databaseErrorCode } from "../db/mysql.ts";
import { ownerScorer } from "./owner-scorer.ts";
import { claimMatchRun, scanMatches } from "./scan.ts";

async function main() {
  const scorer = ownerScorer;
  if (!scorer)
    throw new Error(
      "Connect the name scorer in src/matches/owner-scorer.ts before starting this worker",
    );
  const args = process.argv.slice(2);
  const once = args.length === 1 && args[0] === "--once";
  if (args.length && !once)
    throw new Error("Usage: npm run worker:matches -- [--once]");
  const pool = createDatabasePool(readDatabaseConfig(loadEnvironment()));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.info("HealthIQ match worker running");
  try {
    while (!controller.signal.aborted) {
      try {
        const run = await claimMatchRun(pool);
        if (run) {
          const status = await scanMatches(
            pool,
            run,
            scorer,
            controller.signal,
          );
          console.info({ event: "match_scan", runId: run.run_id, status });
          if (once && status !== "succeeded") process.exitCode = 1;
        }
      } catch (error) {
        if (once) throw error;
        console.error({
          event: "match_worker_poll_failed",
          code: databaseErrorCode(error),
        });
      }
      if (once) break;
      try {
        await setTimeout(750, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Match worker failed");
  process.exitCode = 1;
});
