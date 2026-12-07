import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { loadEnvironment, readDatabaseConfig } from "../config/env.ts";
import { createDatabasePool, databaseErrorCode } from "./mysql.ts";

const directory = new URL("../../migrations/", import.meta.url);
const bootstrapFile = "0001_schema_migrations.sql";

type Migration = {
  version: string;
  filename: string;
  checksum: string;
  sql: string;
};

interface AppliedMigration extends RowDataPacket {
  version: string;
  filename: string;
  checksum: string;
  applied_at: string | null;
}

async function loadMigrations(): Promise<Migration[]> {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((file) => file.isFile() && file.name.endsWith(".sql"))
    .map((file) => file.name)
    .sort();

  if (files[0] !== bootstrapFile) throw new Error(`Expected ${bootstrapFile} first`);

  const migrations: Migration[] = [];
  for (const filename of files) {
    const version = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(filename)?.[1];
    if (!version) throw new Error(`Invalid migration filename ${filename}`);
    if (migrations.at(-1)?.version === version) throw new Error(`Duplicate migration version ${version}`);

    const sql = (await readFile(new URL(filename, directory), "utf8")).replace(/\r\n/g, "\n");
    const checksum = createHash("sha256").update(sql).digest("hex");
    migrations.push({ version, filename, checksum, sql });
  }
  return migrations;
}

async function readHistory(connection: PoolConnection): Promise<AppliedMigration[]> {
  try {
    const [rows] = await connection.query<AppliedMigration[]>(
      "SELECT version, filename, checksum, applied_at FROM schema_migrations ORDER BY version",
    );
    return rows;
  } catch (error) {
    if (databaseErrorCode(error) === "ER_NO_SUCH_TABLE") return [];
    throw error;
  }
}

function validateHistory(migrations: Migration[], applied: AppliedMigration[]): void {
  for (const [index, row] of applied.entries()) {
    const migration = migrations[index];
    if (migration?.filename !== row.filename || migration.version !== row.version) {
      throw new Error(`Migration history differs at ${row.filename}. Check the migration files and ledger.`);
    }
    if (migration.checksum !== row.checksum) throw new Error(`Checksum mismatch for ${row.filename}`);
    if (row.applied_at === null) {
      throw new Error(`Migration ${row.filename} was interrupted or failed. Inspect the schema and ledger before retrying.`);
    }
  }
}

async function applyMigration(connection: PoolConnection, migration: Migration): Promise<void> {
  const { version, filename, checksum, sql } = migration;
  try {
    if (filename === bootstrapFile) {
      // The ledger must exist before it can record its own creation.
      await connection.query(sql);
      await connection.execute(
        "INSERT INTO schema_migrations (version, filename, checksum, applied_at) VALUES (?, ?, ?, UTC_TIMESTAMP(6))",
        [version, filename, checksum],
      );
    } else {
      // A pending ledger row makes interrupted DDL visible on the next run.
      await connection.execute(
        "INSERT INTO schema_migrations (version, filename, checksum) VALUES (?, ?, ?)",
        [version, filename, checksum],
      );
      await connection.query(sql);
      await connection.execute(
        "UPDATE schema_migrations SET applied_at = UTC_TIMESTAMP(6) WHERE version = ?",
        [version],
      );
    }
  } catch (error) {
    throw new Error(`Migration ${filename} failed (${databaseErrorCode(error)})`, { cause: error });
  }
  console.info(`Applied ${filename}`);
}

async function main(): Promise<void> {
  const [command = "apply", ...extra] = process.argv.slice(2);
  if ((command !== "apply" && command !== "status") || extra.length > 0) {
    throw new Error("Usage: npm run migrate -- [apply|status]");
  }
  const migrations = await loadMigrations();
  const config = readDatabaseConfig(loadEnvironment());
  const pool = createDatabasePool({ ...config, connectionLimit: 1 });

  try {
    const connection = await pool.getConnection();
    try {
      // MySQL on Windows can accept different spellings of the same database name.
      const databaseHash = createHash("sha256").update(config.database.toLowerCase()).digest("hex");
      const lockName = `healthiq:migrations:${databaseHash.slice(0, 44)}`;
      const [rows] = await connection.execute<(RowDataPacket & { acquired: number | null })[]>(
        "SELECT GET_LOCK(?, 10) AS acquired",
        [lockName],
      );
      if (rows[0]?.acquired !== 1) throw new Error("Could not acquire the migration lock");
      await connection.query("SET autocommit = 1");

      const applied = await readHistory(connection);
      validateHistory(migrations, applied);
      const pending = migrations.slice(applied.length);

      if (command === "status") {
        for (const migration of applied) console.info(`Applied ${migration.filename}`);
        for (const migration of pending) console.info(`Pending ${migration.filename}`);
      } else {
        for (const migration of pending) await applyMigration(connection, migration);
        if (pending.length === 0) console.info("All migrations are already applied");
      }
    } finally {
      // Closing this dedicated session releases the MySQL lock.
      connection.destroy();
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const code = databaseErrorCode(error);
  console.error(code !== "UNKNOWN_DATABASE_ERROR"
    ? `Migration command failed (${code})`
    : error instanceof Error ? error.message : "Migration command failed");
  process.exitCode = 1;
});
