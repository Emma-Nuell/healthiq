import { once } from "node:events";
import { createServer } from "node:http";
import { analyticsRouter } from "../analytics/router.ts";
import { accessControl } from "../auth/access.ts";
import { authRouter } from "../auth/router.ts";
import { cohortRouter } from "../cohorts/router.ts";
import { loadEnvironment, readAuthConfig, readImportConfig, readServerConfig } from "../config/env.ts";
import { checkDatabase, createDatabasePool } from "../db/mysql.ts";
import { importRouter } from "../imports/router.ts";
import { localUploadStore } from "../imports/storage.ts";
import { ownerScorer } from "../matches/owner-scorer.ts";
import { matchRouter } from "../matches/router.ts";
import { monitoringRouter } from "../monitoring/router.ts";
import { patientRouter } from "../patients/router.ts";
import { createApp } from "./app.ts";

async function main(): Promise<void> {
  const env = loadEnvironment();
  const config = readServerConfig(env);
  const settings = readImportConfig(env);
  const auth = readAuthConfig(env);
  const access = accessControl(auth.secret);
  const pool = createDatabasePool(config.database);
  const uploads = localUploadStore(settings.directory, settings.maxBytes);
  const server = createServer(createApp({
    checkDatabase: () => checkDatabase(pool),
    imports: importRouter(pool, uploads, { ...settings, token: auth.secure ? undefined : settings.token },
      auth.secret ? access : undefined),
    accountApi: authRouter(pool, access, auth),
    patientApi: patientRouter(pool, access),
    matchApi: matchRouter(pool, access, Boolean(ownerScorer)),
    cohortApi: cohortRouter(pool, access),
    analyticsApi: analyticsRouter(pool, access),
    monitoringApi: monitoringRouter(pool, access),
  }));

  try {
    server.listen(config.port, config.host);
    await once(server, "listening");
  } catch (error) {
    await pool.end();
    throw error;
  }
  console.info(`HealthIQ API listening on ${config.host}:${config.port}`);

  const stop = () => {
    server.close(() => {
      void pool.end().catch(() => {
        console.error("Failed to close the MySQL pool");
        process.exitCode = 1;
      });
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Failed to start the HTTP server");
  process.exitCode = 1;
});
