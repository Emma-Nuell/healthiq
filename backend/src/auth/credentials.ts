import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { HttpProblem, positiveInteger } from "../http/problem.ts";

const jwt = createRequire(import.meta.url)("jsonwebtoken") as {
  sign(payload: object, secret: string, options: object): string;
  verify(token: string, secret: string, options: object): unknown;
};

export const accessLifetime = 45 * 60;
export const sessionLifetime = 3 * 24 * 60 * 60;
const roles = ["viewer", "reviewer", "import_admin", "account_admin"] as const;
export type Role = typeof roles[number];
export type Principal = { accountId: number; sessionId: number; roles: Role[] };

export function opaqueToken() {
  return randomBytes(32).toString("base64url");
}

export function tokenHash(token: string) {
  return createHash("sha256").update(token).digest();
}

export function isOpaqueToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function normalizeEmail(value: unknown) {
  if (typeof value !== "string") throw new HttpProblem(400, "INVALID_EMAIL", "Provide an email address");
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpProblem(400, "INVALID_EMAIL", "Provide an email address");
  }
  return email;
}

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(value: unknown) {
  if (typeof value !== "string" || [...value].length < 12 || Buffer.byteLength(value) > 256) {
    throw new HttpProblem(400, "INVALID_PASSWORD", "Use at least 12 characters and at most 256 UTF-8 bytes");
  }
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await derive(value, salt)).toString("hex")}`;
}

export async function verifyPassword(value: unknown, passwordHash: string | undefined) {
  if (typeof value !== "string" || Buffer.byteLength(value) > 256) return false;
  const [salt, key] = (passwordHash ?? `${"0".repeat(32)}:${"0".repeat(128)}`).split(":");
  const expected = Buffer.from(key, "hex");
  const actual = await derive(value, Buffer.from(salt, "hex"));
  return timingSafeEqual(expected, actual) && passwordHash !== undefined;
}

const issuer = "healthiq";
const audience = "healthiq-api";

export function signAccess(secret: string, principal: Principal, expiresIn = accessLifetime) {
  return jwt.sign({ sid: String(principal.sessionId), roles: principal.roles }, secret, {
    algorithm: "HS256", issuer, audience, subject: String(principal.accountId), expiresIn,
  });
}

export function verifyAccess(secret: string, token: string): Principal {
  let payload: unknown;
  try {
    payload = jwt.verify(token, secret, { algorithms: ["HS256"], issuer, audience });
  } catch {
    throw new HttpProblem(401, "INVALID_ACCESS_TOKEN", "The access token is missing, expired, or invalid");
  }
  if (payload && typeof payload === "object") {
    const claims = payload as Record<string, unknown>;
    const accountId = positiveInteger(claims.sub);
    const sessionId = positiveInteger(claims.sid);
    const granted: unknown[] = Array.isArray(claims.roles) ? claims.roles : [];
    if (accountId && sessionId && typeof claims.exp === "number" &&
        granted.includes("viewer") && granted.every((role) => roles.some((known) => known === role))) {
      return { accountId, sessionId, roles: granted as Role[] };
    }
  }
  throw new HttpProblem(401, "INVALID_ACCESS_TOKEN", "The access token is invalid");
}
