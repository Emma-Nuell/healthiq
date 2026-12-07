import type { RequestHandler, Response } from "express";
import { HttpProblem } from "../http/problem.ts";
import { verifyAccess } from "./credentials.ts";
import type { Principal, Role } from "./credentials.ts";

export function accessControl(secret: string | undefined) {
  function fromHeader(header: string | undefined): Principal {
    if (!secret) throw new HttpProblem(503, "AUTH_UNCONFIGURED", "Account authentication is not configured");
    const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
    if (!token) throw new HttpProblem(401, "ACCESS_TOKEN_REQUIRED", "Sign in to access HealthIQ");
    return verifyAccess(secret, token);
  }
  function requireRole(role?: Role): RequestHandler {
    return (req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      const principal = fromHeader(req.get("authorization"));
      if (role && !principal.roles.includes(role)) {
        throw new HttpProblem(403, "PERMISSION_REQUIRED", "This permission is required");
      }
      res.locals.principal = principal;
      next();
    };
  }
  return { fromHeader, requireRole };
}

export type AccessControl = ReturnType<typeof accessControl>;

export function currentPrincipal(res: Response): Principal {
  if (!res.locals.principal) throw new Error("Expected an authenticated principal");
  return res.locals.principal as Principal;
}
