import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { databaseErrorCode } from "../db/mysql.ts";
import { transaction } from "../db/transaction.ts";
import { HttpProblem } from "../http/problem.ts";
import { accessLifetime, hashPassword, normalizeEmail, opaqueToken, sessionLifetime, tokenHash, verifyPassword } from "./credentials.ts";
import type { Principal, Role } from "./credentials.ts";

type Account = RowDataPacket & {
  account_id: number;
  password_hash: string;
  active: number;
  can_review: number;
  can_import: number;
  can_manage_accounts: number;
};
type SessionAccount = Account & { session_id: number; remaining: number; used_at: string | null; revoked_at: string | null };
type Permission = Exclude<Role, "viewer">;
const roleField = { reviewer: "can_review", import_admin: "can_import", account_admin: "can_manage_accounts" } as const;
const sessionJoin = `
  FROM auth_refresh_tokens AS t
  JOIN auth_sessions AS s ON s.session_id = t.session_id
  JOIN accounts AS a ON a.account_id = s.account_id
`;

function principal(account: Account, sessionId: number): Principal {
  const roles: Role[] = ["viewer"];
  for (const [role, field] of Object.entries(roleField)) {
    if (account[field]) roles.push(role as Permission);
  }
  return { accountId: account.account_id, sessionId, roles };
}

export async function requireCurrentPermission(connection: PoolConnection, actor: Principal, role: Permission | "viewer") {
  const [[account]] = await connection.execute<Account[]>(`
    SELECT a.account_id, a.active, a.can_review, a.can_import, a.can_manage_accounts
    FROM accounts AS a JOIN auth_sessions AS s ON s.account_id = a.account_id
    WHERE a.account_id = ? AND s.session_id = ? AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(6)
    FOR SHARE
  `, [actor.accountId, actor.sessionId]);
  if (!account?.active || (role !== "viewer" && !account[roleField[role]])) {
    throw new HttpProblem(403, "PERMISSION_REQUIRED", "Your account does not currently have this permission");
  }
}

export async function audit(
  connection: PoolConnection, actor: number, event: string, target: string, details: object,
) {
  await connection.execute(`
    INSERT INTO audit_events (actor_account_id, event_type, target_key, details, occurred_at)
    VALUES (?, ?, ?, ?, UTC_TIMESTAMP(6))
  `, [actor, event, target, JSON.stringify(details)]);
}

export async function issueInvitation(pool: Pool, actor: Principal, email: string) {
  const token = opaqueToken();
  try {
    await transaction(pool, async (connection) => {
      await requireCurrentPermission(connection, actor, "account_admin");
      const [[account]] = await connection.execute<RowDataPacket[]>("SELECT account_id FROM accounts WHERE email = ?", [email]);
      if (account) throw new HttpProblem(409, "ACCOUNT_EXISTS", "An account already exists for this email");
      const [[current]] = await connection.execute<RowDataPacket[]>(`
        SELECT expires_at > UTC_TIMESTAMP(6) AND accepted_at IS NULL AS pending, accepted_at
        FROM account_invitations WHERE email = ? FOR UPDATE
      `, [email]);
      if (current?.pending || current?.accepted_at) {
        throw new HttpProblem(409, "INVITATION_EXISTS", "An invitation already exists for this email");
      }
      if (current) {
        await connection.execute(`
          UPDATE account_invitations SET token_sha256 = ?, invited_by = ?, issued_at = UTC_TIMESTAMP(6),
            expires_at = DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 24 HOUR) WHERE email = ?
        `, [tokenHash(token), actor.accountId, email]);
      } else {
        await connection.execute(`
          INSERT INTO account_invitations (email, token_sha256, invited_by, issued_at, expires_at)
          VALUES (?, ?, ?, UTC_TIMESTAMP(6), DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 24 HOUR))
        `, [email, tokenHash(token), actor.accountId]);
      }
      await audit(connection, actor.accountId, "invitation_issued", email, {});
    });
  } catch (error) {
    if (databaseErrorCode(error) === "ER_DUP_ENTRY") {
      throw new HttpProblem(409, "INVITATION_EXISTS", "An invitation already exists for this email");
    }
    throw error;
  }
  return token;
}

export async function acceptInvitation(pool: Pool, token: string, password: unknown) {
  const passwordHash = await hashPassword(password);
  return transaction(pool, async (connection) => {
    const [[invite]] = await connection.execute<RowDataPacket[]>(`
      SELECT email, invited_by FROM account_invitations
      WHERE token_sha256 = ? AND accepted_at IS NULL AND expires_at > UTC_TIMESTAMP(6) FOR UPDATE
    `, [tokenHash(token)]);
    if (!invite) throw new HttpProblem(400, "INVALID_INVITATION", "This invitation is invalid, expired, or already used");
    const [account] = await connection.execute<ResultSetHeader>(`
      INSERT INTO accounts (email, password_hash, created_at) VALUES (?, ?, UTC_TIMESTAMP(6))
    `, [invite.email, passwordHash]);
    await connection.execute(
      "UPDATE account_invitations SET accepted_at = UTC_TIMESTAMP(6) WHERE email = ?", [invite.email],
    );
    await audit(connection, account.insertId, "invitation_accepted", String(account.insertId), { invitedBy: invite.invited_by });
    return account.insertId;
  });
}

export async function login(pool: Pool, email: string, password: unknown) {
  const [[account]] = await pool.execute<Account[]>("SELECT * FROM accounts WHERE email = ?", [email]);
  if (!await verifyPassword(password, account?.password_hash) || !account?.active) {
    throw new HttpProblem(401, "INVALID_CREDENTIALS", "Email or password is invalid");
  }
  const refresh = opaqueToken();
  return transaction(pool, async (connection) => {
    const [[current]] = await connection.execute<Account[]>(
      "SELECT * FROM accounts WHERE account_id = ? FOR SHARE", [account.account_id],
    );
    if (!current?.active || current.password_hash !== account.password_hash) {
      throw new HttpProblem(401, "INVALID_CREDENTIALS", "Email or password is invalid");
    }
    const [session] = await connection.execute<ResultSetHeader>(`
      INSERT INTO auth_sessions (account_id, expires_at)
      VALUES (?, DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 3 DAY))
    `, [account.account_id]);
    await connection.execute(
      "INSERT INTO auth_refresh_tokens (token_sha256, session_id) VALUES (?, ?)", [tokenHash(refresh), session.insertId],
    );
    return { principal: principal(current, session.insertId), refresh, remaining: sessionLifetime };
  });
}

export async function refreshSession(pool: Pool, token: string) {
  const next = opaqueToken();
  return transaction(pool, async (connection) => {
    const [[session]] = await connection.execute<SessionAccount[]>(`
      SELECT a.account_id, a.active, a.can_review, a.can_import, a.can_manage_accounts,
        s.session_id, s.revoked_at, t.used_at, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(6), s.expires_at) AS remaining
      ${sessionJoin}
      WHERE t.token_sha256 = ? FOR UPDATE
    `, [tokenHash(token)]);
    if (!session?.active || session.revoked_at || session.remaining <= 0) return;
    if (session.used_at) {
      await connection.execute(
        "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(6) WHERE session_id = ?", [session.session_id],
      );
      return;
    }
    await connection.execute(
      "UPDATE auth_refresh_tokens SET used_at = UTC_TIMESTAMP(6) WHERE token_sha256 = ?", [tokenHash(token)],
    );
    await connection.execute(
      "INSERT INTO auth_refresh_tokens (token_sha256, session_id) VALUES (?, ?)", [tokenHash(next), session.session_id],
    );
    return {
      principal: principal(session, session.session_id),
      refresh: next,
      remaining: session.remaining,
    };
  });
}

export async function logout(pool: Pool, token: string) {
  await pool.execute(`
    UPDATE auth_sessions AS s JOIN auth_refresh_tokens AS t ON t.session_id = s.session_id
    SET s.revoked_at = UTC_TIMESTAMP(6) WHERE t.token_sha256 = ? AND s.revoked_at IS NULL
  `, [tokenHash(token)]);
}

export async function setPermissions(
  pool: Pool, actor: Principal, accountId: number,
  permissions: { reviewer?: boolean; importAdmin?: boolean },
) {
  return transaction(pool, async (connection) => {
    await requireCurrentPermission(connection, actor, "account_admin");
    const [[target]] = await connection.execute<Account[]>(
      "SELECT * FROM accounts WHERE account_id = ? FOR UPDATE", [accountId],
    );
    if (!target) throw new HttpProblem(404, "ACCOUNT_NOT_FOUND", "Account was not found");
    const before = { reviewer: Boolean(target.can_review), importAdmin: Boolean(target.can_import) };
    const after = { ...before, ...permissions };
    await connection.execute("UPDATE accounts SET can_review = ?, can_import = ? WHERE account_id = ?", [
      after.reviewer, after.importAdmin, accountId,
    ]);
    await audit(connection, actor.accountId, "permissions_changed", String(accountId), { before, after });
    return after;
  });
}

export async function bootstrapAdmin(pool: Pool, email: unknown, password: unknown) {
  const normalized = normalizeEmail(email);
  const passwordHash = await hashPassword(password);
  const connection = await pool.getConnection();
  try {
    const [[locked]] = await connection.query<RowDataPacket[]>(
      "SELECT GET_LOCK(CONCAT('healthiq:account:', LEFT(SHA2(DATABASE(), 256), 40)), 10) AS acquired",
    );
    if (locked.acquired !== 1) throw new Error("Could not acquire the account setup lock");
    const [accounts] = await connection.query<RowDataPacket[]>("SELECT account_id FROM accounts LIMIT 1");
    if (accounts.length) throw new Error("The first account administrator has already been provisioned");
    const [account] = await connection.execute<ResultSetHeader>(`
      INSERT INTO accounts (email, password_hash, can_manage_accounts, created_at)
      VALUES (?, ?, TRUE, UTC_TIMESTAMP(6))
    `, [normalized, passwordHash]);
    return account.insertId;
  } finally {
    connection.destroy();
  }
}

export function accessDuration(remaining: number) {
  return Math.min(accessLifetime, remaining);
}
