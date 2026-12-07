import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { RequestHandler, Response } from "express";
import type { Pool, PoolConnection } from "mysql2/promise";
import { currentPrincipal } from "../auth/access.ts";
import type { AccessControl } from "../auth/access.ts";
import { requireCurrentPermission } from "../auth/accounts.ts";
import { transaction } from "../db/transaction.ts";
import { columns } from "./contract.ts";
import type { Entity } from "./contract.ts";
import { findJob, importErrors, submitJob } from "./jobs.ts";
import { UploadTooLarge } from "./storage.ts";
import type { UploadStore } from "./storage.ts";

type ImportAccess = { token?: string; admin: string; maxBytes: number };

function error(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function unsigned(value: unknown) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return NaN;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : NaN;
}

export function importRouter(pool: Pool, store: UploadStore, access: ImportAccess, namedAccess?: AccessControl) {
  const router = Router();
  const expected = access.token ? digest(access.token) : undefined;
  const requireAdmin: RequestHandler = (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const supplied = /^Bearer (\S+)$/i.exec(req.get("authorization") ?? "")?.[1];
    if (expected && supplied && timingSafeEqual(digest(supplied), expected)) return next();
    if (namedAccess) return namedAccess.requireRole()(req, res, next);
    if (!expected) {
      error(res, 503, "IMPORT_AUTH_UNCONFIGURED", "Import administrator access is not configured");
      return;
    }
    res.setHeader("WWW-Authenticate", "Bearer");
    error(res, 401, "IMPORT_ADMIN_REQUIRED", "An import administrator credential is required");
  };
  const requireImportRead: RequestHandler = (req, res, next) => requireAdmin(req, res, (cause) => {
    if (cause) return next(cause);
    if (res.locals.principal && !currentPrincipal(res).roles.includes("import_admin")) {
      return error(res, 403, "PERMISSION_REQUIRED", "Import administrator permission is required");
    }
    next();
  });

  router.post("/imports", requireAdmin, async (req, res) => {
    const { source, entity } = req.query;
    if (typeof source !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(source)) {
      return error(res, 400, "INVALID_IMPORT_SOURCE", "Provide a stable source identifier of at most 64 characters");
    }
    if (typeof entity !== "string" || !Object.hasOwn(columns, entity)) {
      return error(res, 400, "INVALID_IMPORT_ENTITY", "Select one supported source entity");
    }
    const filename = req.get("x-file-name");
    if (!filename?.trim() || [...filename].length > 255 || /[\\/]/.test(filename)) {
      return error(res, 400, "INVALID_FILENAME", "Provide the original basename in X-File-Name");
    }
    const contentType = req.get("content-type")?.split(";")[0].trim().toLowerCase();
    const contentEncoding = req.get("content-encoding")?.toLowerCase() ?? "identity";
    const format = contentType === "text/csv" || contentType === "application/csv" ? "csv"
      : contentType === "application/json" ? "json" : undefined;
    if (!format || contentEncoding !== "identity") {
      return error(res, 415, "UNSUPPORTED_IMPORT_FORMAT", "Upload uncompressed CSV or a JSON array as the request body");
    }
    if (unsigned(req.get("content-length")) > access.maxBytes) {
      return error(res, 413, "UPLOAD_TOO_LARGE", "Upload exceeds the configured size limit");
    }
    try {
      const principal = res.locals.principal ? currentPrincipal(res) : undefined;
      const authorize = principal ? async (connection: PoolConnection) => {
        await requireCurrentPermission(connection, principal, "import_admin");
      } : undefined;
      if (authorize) await transaction(pool, authorize);
      const upload = await store.save(req);
      const admin = principal ? `account:${principal.accountId}` : access.admin;
      const result = await submitJob(pool, { source, entity: entity as Entity, format, filename, admin, upload }, authorize);
      res.setHeader("Location", `/api/imports/${result.id}`);
      res.status(result.reused ? 200 : 202).json(result);
    } catch (cause) {
      if (!(cause instanceof UploadTooLarge)) throw cause;
      req.resume();
      return error(res, 413, "UPLOAD_TOO_LARGE", cause.message);
    }
  });

  const details: RequestHandler = async (req, res) => {
    const id = unsigned(req.params.id);
    if (!(id > 0)) return error(res, 400, "INVALID_JOB_ID", "Provide a positive job ID");
    const job = await findJob(pool, id);
    if (!job) return error(res, 404, "IMPORT_NOT_FOUND", "Import does not exist");
    res.json(job);
  };
  router.get("/imports/:id", requireImportRead, details);
  router.get("/jobs/:id", requireImportRead, details);
  router.get("/imports/:id/errors", requireImportRead, async (req, res) => {
    const id = unsigned(req.params.id);
    const after = unsigned(req.query.after ?? "0");
    const limit = unsigned(req.query.limit ?? "50");
    if (!(id > 0 && after >= 0 && limit > 0 && limit <= 100)) {
      return error(res, 400, "INVALID_ERROR_PAGE", "Provide a valid job ID, cursor, and page size of up to 100");
    }
    if (!await findJob(pool, id)) return error(res, 404, "IMPORT_NOT_FOUND", "Import does not exist");
    res.json(await importErrors(pool, id, after, limit));
  });
  return router;
}
