import { createPool } from "mysql2/promise";
import type { Pool } from "mysql2/promise";
import type { DatabaseConfig } from "../config/env.ts";

const databaseTimeoutMs = 2_000;

export function createDatabasePool(config: DatabaseConfig): Pool {
  return createPool({
    ...config,
    charset: "utf8mb4",
    dateStrings: true,
    multipleStatements: false,
    timezone: "Z",
    connectTimeout: databaseTimeoutMs,
    waitForConnections: false,
  });
}

export async function checkDatabase(pool: Pool): Promise<void> {
  await pool.query({ sql: "SELECT 1", timeout: databaseTimeoutMs });
}

export function databaseErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    if (typeof error.code === "string") return error.code;
  }
  return "UNKNOWN_DATABASE_ERROR";
}
