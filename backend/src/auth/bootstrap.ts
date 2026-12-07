import { loadEnvironment, readDatabaseConfig } from "../config/env.ts";
import { createDatabasePool } from "../db/mysql.ts";
import { bootstrapAdmin } from "./accounts.ts";

async function main() {
  const env = loadEnvironment();
  const pool = createDatabasePool(readDatabaseConfig(env));
  try {
    const id = await bootstrapAdmin(pool, env.BOOTSTRAP_ADMIN_EMAIL, env.BOOTSTRAP_ADMIN_PASSWORD);
    console.info(`Initial account administrator created with ID ${id}`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Account setup failed");
  process.exitCode = 1;
});
