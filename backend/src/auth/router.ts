import { Router } from "express";
import type { CookieOptions, Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Pool } from "mysql2/promise";
import { HttpProblem, positiveInteger, readObject } from "../http/problem.ts";
import { currentPrincipal } from "./access.ts";
import type { AccessControl } from "./access.ts";
import { acceptInvitation, accessDuration, issueInvitation, login, logout, refreshSession, setPermissions } from "./accounts.ts";
import { isOpaqueToken, normalizeEmail, signAccess } from "./credentials.ts";

type Options = { secret?: string; secure: boolean; inviteUrl: URL };
const refreshCookie = "healthiq_refresh";

function refreshToken(header: string | undefined) {
  const token = header?.split(";").map((part) => part.trim()).filter((part) => part.startsWith(`${refreshCookie}=`));
  const value = token?.length === 1 ? token[0].slice(refreshCookie.length + 1) : undefined;
  return isOpaqueToken(value) ? value : undefined;
}

export function authRouter(pool: Pool, access: AccessControl, options: Options) {
  const router = Router();
  const cookie: CookieOptions = { httpOnly: true, secure: options.secure, sameSite: "strict", path: "/api/auth" };
  const limit = rateLimit({
    windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false,
    message: { error: { code: "AUTH_RATE_LIMITED", message: "Too many sign-in attempts" } },
  });

  router.use("/auth", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!options.secret) throw new HttpProblem(503, "AUTH_UNCONFIGURED", "Account authentication is not configured");
    next();
  });

  function signedIn(res: Response, session: NonNullable<Awaited<ReturnType<typeof refreshSession>>>) {
    if (!options.secret) throw new Error("Expected authentication configuration");
    const expiresIn = accessDuration(session.remaining);
    res.cookie(refreshCookie, session.refresh, { ...cookie, maxAge: session.remaining * 1000 });
    res.json({
      accessToken: signAccess(options.secret, session.principal, expiresIn),
      expiresIn,
      account: { id: session.principal.accountId, roles: session.principal.roles },
    });
  }

  router.post("/auth/invitations", access.requireRole(), async (req, res) => {
    const email = normalizeEmail(readObject(req.body).email);
    const token = await issueInvitation(pool, currentPrincipal(res), email);
    const link = new URL(options.inviteUrl);
    link.hash = new URLSearchParams({ token }).toString();
    res.status(201).json({ invitationUrl: link.href, expiresIn: 24 * 60 * 60 });
  });
  router.post("/auth/invitations/accept", limit, async (req, res) => {
    const { token, password } = readObject(req.body);
    if (!isOpaqueToken(token)) throw new HttpProblem(400, "INVALID_INVITATION", "Provide a valid invitation");
    res.status(201).json({ accountId: await acceptInvitation(pool, token, password) });
  });
  router.post("/auth/login", limit, async (req, res) => {
    const { email, password } = readObject(req.body);
    signedIn(res, await login(pool, normalizeEmail(email), password));
  });
  router.post("/auth/refresh", async (req, res) => {
    const token = refreshToken(req.get("cookie"));
    const session = token ? await refreshSession(pool, token) : undefined;
    if (!session) {
      res.clearCookie(refreshCookie, cookie);
      throw new HttpProblem(401, "REFRESH_REQUIRED", "Sign in again to renew your access");
    }
    signedIn(res, session);
  });
  router.post("/auth/logout", async (req, res) => {
    const token = refreshToken(req.get("cookie"));
    if (token) await logout(pool, token);
    res.clearCookie(refreshCookie, cookie).status(204).end();
  });
  router.patch("/auth/accounts/:id/permissions", access.requireRole(), async (req, res) => {
    const id = positiveInteger(req.params.id);
    const fields = Object.entries(readObject(req.body));
    if (!id || !fields.length || fields.some(([key, value]) =>
      !["reviewer", "importAdmin"].includes(key) || typeof value !== "boolean")) {
      throw new HttpProblem(400, "INVALID_PERMISSIONS", "Provide an account ID and boolean permission changes");
    }
    const permissions = Object.fromEntries(fields) as { reviewer?: boolean; importAdmin?: boolean };
    res.json(await setPermissions(pool, currentPrincipal(res), id, permissions));
  });
  return router;
}
