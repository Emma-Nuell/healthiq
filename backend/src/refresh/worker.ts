import { setTimeout } from "node:timers/promises";
import { loadEnvironment, readDatabaseConfig } from "../config/env.ts";
import { createDatabasePool, databaseErrorCode } from "../db/mysql.ts";
import { processRefresh } from "./process.ts";
import { refreshStatus, seedRefreshQueue } from "./queue.ts";

async function main() {
  const [mode = "--watch", ...extra] = process.argv.slice(2);
  if (extra.length || !["--watch", "--drain", "--seed"].includes(mode)) {
    throw new Error("Usage: npm run worker:refresh -- [--watch|--drain|--seed]");
  }
  const pool = createDatabasePool(readDatabaseConfig(loadEnvironment()));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    if (mode === "--seed") {
      await seedRefreshQueue(pool);
      console.info(await refreshStatus(pool));
      return;
    }
    let processed = 0;
    while (!controller.signal.aborted) {
      try {
        const work = await processRefresh(pool);
        if (work) {
          if (work.status === "succeeded") processed++;
          else console.error({ event: "refresh_error", ...work });
          continue;
        }
        if (mode === "--drain") {
          const status = await refreshStatus(pool);
          console.info({ processed, ...status });
          if (status.failed || status.pending) process.exitCode = 1;
          return;
        }
      } catch (error) {
        if (mode === "--drain") throw error;
        console.error({ event: "refresh_poll_failed", code: databaseErrorCode(error) });
      }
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
  console.error(error instanceof Error ? error.message : "Refresh worker failed");
  process.exitCode = 1;
});
