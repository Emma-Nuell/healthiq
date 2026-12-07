import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import express from "express";
import type { ErrorRequestHandler, Router } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { databaseErrorCode } from "../db/mysql.ts";
import { HttpProblem } from "./problem.ts";

type AppOptions = {
  checkDatabase: () => Promise<void>;
  imports?: Router;
  accountApi?: Router;
  patientApi?: Router;
  matchApi?: Router;
  cohortApi?: Router;
  analyticsApi?: Router;
  monitoringApi?: Router;
  logger?: Pick<Console, "info" | "warn" | "error">;
};

export function createApp({
  checkDatabase, imports, accountApi, patientApi, matchApi, cohortApi, analyticsApi, monitoringApi, logger = console,
}: AppOptions) {
  const app = express();
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const startedAt = performance.now();
    res.setHeader("X-Request-Id", requestId);
    res.on("finish", () => {
      logger.info({
        event: "http_request",
        requestId,
        method: req.method,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - startedAt),
      });
    });
    next();
  });
  app.use(helmet());

  app.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ status: "ok", timestamp: new Date().toISOString(), uptime: process.uptime() });
  });

  app.get("/api/ready", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await checkDatabase();
      res.json({ status: "ready", database: "reachable" });
    } catch (error) {
      logger.warn({
        event: "database_unavailable",
        requestId: res.getHeader("X-Request-Id"),
        code: databaseErrorCode(error),
      });
      res.status(503).json({ status: "unavailable", database: "unavailable" });
    }
  });

  app.use(rateLimit({
    windowMs: 60_000,
    limit: 1_000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many requests" } },
  }));
  if (imports) app.use("/api", imports);
  app.use(express.json());
  if (accountApi) app.use("/api", accountApi);
  if (patientApi) app.use("/api", patientApi);
  if (matchApi) app.use("/api", matchApi);
  if (cohortApi) app.use("/api", cohortApi);
  if (analyticsApi) app.use("/api", analyticsApi);
  if (monitoringApi) app.use("/api", monitoringApi);

  app.get("/", (_req, res) => {
    res.send("Express app is running");
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
  });

  const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpProblem) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }

    if (typeof error === "object" && error !== null && "type" in error) {
      if (error.type === "entity.parse.failed") {
        res.status(400).json({ error: { code: "INVALID_JSON", message: "Request body is not valid JSON" } });
        return;
      }
      if (error.type === "entity.too.large") {
        res.status(413).json({ error: { code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds the size limit" } });
        return;
      }
    }

    logger.error({ event: "http_error", requestId: res.getHeader("X-Request-Id"), code: databaseErrorCode(error) });
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Unexpected server error" } });
  };
  app.use(handleError);
  return app;
}
