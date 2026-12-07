import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

export function loadEnvironment(): NodeJS.ProcessEnv {
  const explicitFile = process.env.HEALTHIQ_ENV_FILE;
  if (explicitFile !== undefined) {
    if (!explicitFile.trim()) throw new Error("HEALTHIQ_ENV_FILE must name an env file");
    loadEnvFile(explicitFile);
  } else {
    const localFile = existsSync(".env.local") ? ".env.local" : ".env";
    if (existsSync(localFile)) loadEnvFile(localFile);
  }
  return process.env;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value?.trim()) throw new Error(`${key} is required`);
  return value;
}

function integer(
  env: NodeJS.ProcessEnv,
  key: string,
  defaultValue: number,
  maximum: number,
): number {
  const raw = env[key];
  if (raw === undefined) return defaultValue;

  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${key} must be an integer from 1 to ${maximum}`);
  }
  return value;
}

export function readDatabaseConfig(env: NodeJS.ProcessEnv) {
  return {
    host: required(env, "DB_HOST").trim(),
    port: integer(env, "DB_PORT", 3306, 65_535),
    user: required(env, "DB_USER").trim(),
    password: required(env, "DB_PASSWORD"),
    database: required(env, "DB_NAME").trim(),
    connectionLimit: integer(env, "DB_POOL_SIZE", 5, 100),
  };
}

export type DatabaseConfig = ReturnType<typeof readDatabaseConfig>;

export function readServerConfig(env: NodeJS.ProcessEnv) {
  return {
    host: env.HOST === undefined ? "127.0.0.1" : required(env, "HOST").trim(),
    port: integer(env, "PORT", 4000, 65_535),
    database: readDatabaseConfig(env),
  };
}

export function readImportConfig(env: NodeJS.ProcessEnv) {
  const token = env.IMPORT_ADMIN_TOKEN?.trim() || undefined;
  if (token && (token.length < 32 || !/^[A-Za-z0-9_.~-]+$/.test(token))) {
    throw new Error("IMPORT_ADMIN_TOKEN must contain at least 32 URL-safe characters");
  }
  const admin = env.IMPORT_ADMIN_ID || "import-admin";
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(admin)) throw new Error("Invalid IMPORT_ADMIN_ID");
  return {
    token,
    admin,
    directory: env.IMPORT_UPLOAD_DIR?.trim() ||
      fileURLToPath(new URL("../../../.local/uploads/", import.meta.url)),
    maxBytes: integer(env, "IMPORT_MAX_BYTES", 4 * 1024 ** 3, Number.MAX_SAFE_INTEGER),
  };
}

export function readAuthConfig(env: NodeJS.ProcessEnv) {
  const secret = env.AUTH_JWT_SECRET?.trim() || undefined;
  const secure = env.NODE_ENV === "production";
  if ((secret && Buffer.byteLength(secret, "utf8") < 32) || (secure && !secret)) {
    throw new Error("AUTH_JWT_SECRET must contain at least 32 bytes for account authentication");
  }
  const inviteUrl = new URL(env.AUTH_INVITE_URL || "http://localhost:5173/accept-invite");
  if (!["http:", "https:"].includes(inviteUrl.protocol) || (secure && inviteUrl.protocol !== "https:") ||
      inviteUrl.username || inviteUrl.password) {
    throw new Error("AUTH_INVITE_URL must be a valid invitation page URL using HTTPS in production");
  }
  return { secret, secure, inviteUrl };
}
