import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { accessControl } from "../../src/auth/access.ts";
import { hashPassword, signAccess, verifyAccess } from "../../src/auth/credentials.ts";
import { authRouter } from "../../src/auth/router.ts";
import { loadEnvironment, readDatabaseConfig } from "../../src/config/env.ts";
import { createDatabasePool } from "../../src/db/mysql.ts";
import { createApp } from "../../src/http/app.ts";
import { ownerScorer, type NameScorer } from "../../src/matches/owner-scorer.ts";
import { matchRouter } from "../../src/matches/router.ts";
import { claimMatchRun, scanMatches } from "../../src/matches/scan.ts";
import { patientRouter } from "../../src/patients/router.ts";

async function insert(pool: Pool, query: string, parameters: (string | number | Buffer | null)[]) {
  const [result] = await pool.execute<ResultSetHeader>(query, parameters);
  return result.insertId;
}

test("M4 account, patient, match and scan APIs preserve reviewed identities and provenance", async (t) => {
  process.env.HEALTHIQ_ENV_FILE ??= ".env.test";
  const config = readDatabaseConfig(loadEnvironment());
  assert.match(config.database, /_test$/);
  const pool = createDatabasePool(config);
  const key = randomUUID();
  const email = `admin-${key}@example.invalid`;
  const reviewerEmail = `reviewer-${key}@example.invalid`;
  const password = "fixture test password only";
  const secret = randomBytes(32).toString("base64url");
  const access = accessControl(secret);
  const app = createApp({
    checkDatabase: async () => {},
    accountApi: authRouter(pool, access, { secret, secure: false, inviteUrl: new URL("http://localhost/accept-invite") }),
    patientApi: patientRouter(pool, access),
    matchApi: matchRouter(pool, access, Boolean(ownerScorer)),
    logger: { info() {}, warn() {}, error(error: unknown) { t.diagnostic(JSON.stringify(error)); } },
  });
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = `http://127.0.0.1:${address.port}/api`;
  const accountIds: number[] = [];
  const patientIds: number[] = [];
  const sourceIds = ["A", "B", "C", "D", "E"].map((label) => `${key}-${label}`);
  const facilityA = `FA-${key}`;
  const facilityB = `FB-${key}`;
  const facilityC = `FC-${key}`;
  const fixture: { fileId?: number } = {};
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    try {
      for (const account of accountIds) {
        await pool.execute("DELETE FROM audit_events WHERE actor_account_id = ?", [account]);
        await pool.execute("DELETE FROM match_runs WHERE requested_by = ?", [account]);
      }
      await pool.execute("DELETE FROM account_invitations WHERE email IN (?, ?)", [email, reviewerEmail]);
      const { fileId } = fixture;
      if (fileId) {
        for (const entity of ["observations", "appointments", "medication_dispenses", "encounters"]) {
          await pool.execute(`DELETE FROM ${entity} WHERE source_file_id = ?`, [fileId]);
        }
        for (const source of sourceIds) {
          await pool.execute("DELETE FROM match_candidates WHERE left_source_id = ? OR right_source_id = ?", [source, source]);
        }
        await pool.execute("DELETE FROM source_patients WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM facilities WHERE source_file_id = ?", [fileId]);
        await pool.execute("DELETE FROM source_files WHERE source_file_id = ?", [fileId]);
      }
      for (const patient of patientIds.reverse()) {
        await pool.execute("DELETE FROM refresh_queue WHERE kind = 'patient' AND entity_id = ?", [String(patient)]);
        await pool.execute("DELETE FROM patients WHERE patient_id = ?", [patient]);
      }
      for (const account of accountIds.reverse()) {
        await pool.execute(`DELETE t FROM auth_refresh_tokens t JOIN auth_sessions s ON s.session_id = t.session_id
          WHERE s.account_id = ?`, [account]);
        await pool.execute("DELETE FROM auth_sessions WHERE account_id = ?", [account]);
        await pool.execute("DELETE FROM accounts WHERE account_id = ?", [account]);
      }
    } finally {
      await pool.end();
    }
  });

  async function call(path: string, status: number, options: { method?: string; token?: string; cookie?: string; data?: object } = {}) {
    const headers = new Headers();
    if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
    if (options.cookie) headers.set("Cookie", options.cookie);
    if (options.data) headers.set("Content-Type", "application/json");
    const response = await fetch(`${root}${path}`, { method: options.method, headers,
      body: options.data ? JSON.stringify(options.data) : undefined });
    const body = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(body)}`);
    return { body, cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }

  const adminId = await insert(pool, `INSERT INTO accounts (email, password_hash, can_manage_accounts, created_at)
    VALUES (?, ?, TRUE, UTC_TIMESTAMP(6))`, [email, await hashPassword(password)]);
  accountIds.push(adminId);
  await call("/patients", 401);
  await call("/auth/login", 401, { method: "POST", data: { email, password: "wrong password" } });
  const admin = await call("/auth/login", 200, { method: "POST", data: { email, password } });
  const adminToken = admin.body.accessToken as string;
  assert.equal(admin.body.expiresIn, 45 * 60);
  await call("/patients", 401, { token: `${adminToken}bad` });
  await call("/patients", 401, { token: signAccess(secret, verifyAccess(secret, adminToken), -1) });
  const invitation = await call("/auth/invitations", 201, { method: "POST", token: adminToken, data: { email: reviewerEmail } });
  const token = new URLSearchParams(new URL(invitation.body.invitationUrl).hash.slice(1)).get("token");
  const invite = { method: "POST", data: { token, password } };
  const accepted = await call("/auth/invitations/accept", 201, invite);
  const reviewerId = accepted.body.accountId as number;
  accountIds.push(reviewerId);
  await call("/auth/invitations/accept", 400, invite);
  const viewer = await call("/auth/login", 200, { method: "POST", data: { email: reviewerEmail, password } });
  assert.deepEqual(viewer.body.account.roles, ["viewer"]);
  await call("/patients/match-candidates", 403, { token: viewer.body.accessToken });
  const reviewerPermission = (reviewer: boolean) => call(`/auth/accounts/${reviewerId}/permissions`, 200,
    { method: "PATCH", token: adminToken, data: { reviewer } });
  await reviewerPermission(true);
  const refresh = (status: number, cookie?: string) => call("/auth/refresh", status, { method: "POST", cookie });
  const reviewer = await refresh(200, viewer.cookie);
  const reviewerToken = reviewer.body.accessToken as string;
  assert.deepEqual(reviewer.body.account.roles, ["viewer", "reviewer"]);
  assert.notEqual(reviewer.cookie, viewer.cookie);

  const fileId = await insert(pool, "INSERT INTO source_files (original_filename, content_sha256) VALUES (?, ?)",
    [`m4-${key}`, createHash("sha256").update(key).digest()]);
  fixture.fileId = fileId;
  for (const facility of [facilityA, facilityB, facilityC]) {
    await pool.execute(`INSERT INTO facilities (facility_id, facility_name, region, facility_type, source_file_id)
      VALUES (?, ?, 'test', 'clinic', ?)`, [facility, facility, fileId]);
  }
  const surname = `Adebayo ${key}`;
  const sourceRecords = [
    [facilityA, "John", surname, "1990-05-12", ` ${key} `],
    [facilityB, "Jon", ` ${surname.toUpperCase()} `, "1990-05-12", key],
    [facilityC, "John", surname, "1989-11-18", key],
    [facilityB, "John", `Adebayor ${key}`, "1982-11-03", null],
    [facilityC, "Johnny", surname, "1990-05-12", null],
  ];
  for (const [index, [facility, firstName, lastName, dob, contact]] of sourceRecords.entries()) {
    const patientId = await insert(pool, "INSERT INTO patients (merged_into_patient_id) VALUES (NULL)", []);
    patientIds.push(patientId);
    await pool.execute(`INSERT INTO source_patients (patient_source_id, facility_id, local_patient_id, patient_id,
      first_name, last_name, date_of_birth, phone_token, source_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [sourceIds[index], facility, sourceIds[index], patientId, firstName, lastName, dob, contact, fileId]);
  }
  const eventId = `e-${key}`;
  await pool.execute(`INSERT INTO encounters (encounter_id, patient_source_id, encounter_at, encounter_type, source_file_id)
    VALUES (?, ?, '2025-03-20', 'OUTPATIENT', ?)`, [eventId, sourceIds[1], fileId]);
  await pool.execute(`INSERT INTO observations (observation_id, encounter_id, test_code, value_numeric, unit,
    observed_at, received_at, source_file_id) VALUES (?, ?, 'CREAT', 1.0, 'mg/dL', '2025-03-19', '2025-04-10', ?)`,
  [`o-${key}`, eventId, fileId]);
  await pool.execute(`INSERT INTO medication_dispenses (dispense_id, patient_source_id, facility_id,
    medication_code, dispense_date, days_supply, source_file_id) VALUES (?, ?, ?, 'SYN_MED_A', '2025-03-20', 30, ?)`,
  [`d-${key}`, sourceIds[0], facilityA, fileId]);
  await pool.execute(`INSERT INTO appointments (appointment_id, patient_source_id, facility_id, scheduled_at, status,
    source_file_id) VALUES (?, ?, ?, '2025-03-21', 'SCHEDULED', ?)`, [`a-${key}`, sourceIds[4], facilityC, fileId]);

  const runScan = async (nameScorer: NameScorer, interrupt = false) => {
    const queued = await call("/patients/match-runs", 202, { token: reviewerToken, method: "POST" });
    await call("/patients/match-runs", 409, { token: reviewerToken, method: "POST" });
    let run = await claimMatchRun(pool);
    assert.equal(run?.run_id, queued.body.id);
    assert.ok(run);
    assert.equal(await claimMatchRun(pool), undefined);
    if (interrupt) {
      const controller = new AbortController();
      const interrupted = await scanMatches(pool, run, (left, right) => {
        controller.abort();
        return nameScorer(left, right);
      }, controller.signal);
      assert.equal(interrupted, "interrupted");
      assert.equal(run.last_anchor, sourceIds[0]);
      const abandoned = run;
      await pool.execute("UPDATE match_runs SET lease_until = UTC_TIMESTAMP(6) WHERE run_id = ?", [run.run_id]);
      run = await claimMatchRun(pool);
      assert.ok(run);
      assert.equal(run.last_anchor, sourceIds[0]);
      assert.equal(await scanMatches(pool, abandoned, nameScorer), "claim_lost");
    }
    const result = await scanMatches(pool, run, nameScorer);
    const job = await call(`/patients/match-runs/${run.run_id}`, 200, { token: reviewerToken });
    assert.equal(result, "succeeded", JSON.stringify(job.body));
    return job.body;
  };
  // Fixed evidence makes the interrupted run deterministic before rescoring with the real scorer.
  const initialScorer: NameScorer = (a, b) => ({
    firstNamePoints: a.firstName === b.firstName ? 20 : 10,
    lastNamePoints: 20,
    exactFullName: a.firstName === b.firstName,
  });
  const scan = await runScan(initialScorer, true);
  assert.equal(scan.compared, 5);
  assert.equal(scan.eligible, 4);
  const listed = await call("/patients/match-candidates?limit=1", 200, { token: reviewerToken });
  const first = listed.body.items[0];
  assert.deepEqual([first.leftPatient.id, first.rightPatient.id], sourceIds.slice(0, 2));
  assert.deepEqual(first.evidence.blocks, { contact: true, surnameYear: true });
  assert.equal(first.score, 90);
  const next = await call(`/patients/match-candidates?cursor=${listed.body.nextCursor}`, 200, { token: reviewerToken });
  const other = next.body.items;
  const conflict = other.find((item: typeof first) => item.priority === "dob_conflict");
  assert.equal(conflict?.score, 20);
  assert.equal(other.at(-1)?.id, conflict.id);
  const chain = other.find((item: typeof first) => item.leftPatient.id === sourceIds[1] && item.rightPatient.id === sourceIds[4]);
  assert.ok(chain);
  assert.equal(other.length, 3);
  const realScan = await runScan(ownerScorer);
  assert.equal(realScan.compared, 5);
  assert.equal(realScan.eligible, 4);
  const rescored = await call("/patients/match-candidates", 200, { token: reviewerToken });
  assert.equal(rescored.body.items[0].id, first.id);
  assert.equal(rescored.body.items[0].score, 95);
  assert.deepEqual(rescored.body.items[0].evidence.name, {
    firstNamePoints: 15, lastNamePoints: 20, exactFullName: false,
  });
  const actualCandidates: (typeof first)[] = rescored.body.items;
  assert.equal(actualCandidates.length, 4);
  assert.ok(actualCandidates.every((item) => item.leftPatient.id !== sourceIds[3] && item.rightPatient.id !== sourceIds[3]));
  const realConflict = actualCandidates.at(-1);
  assert.equal(realConflict?.id, conflict.id);
  assert.equal(realConflict?.score, 20);
  assert.equal(realConflict?.priority, "dob_conflict");
  assert.equal(realConflict?.evidence.birthDate, "conflict");
  const missingContact = actualCandidates.find((item) => item.id === chain.id);
  assert.equal(missingContact?.score, 70);
  assert.equal(missingContact?.priority, "standard");
  assert.equal(missingContact?.evidence.contactMatch, false);

  const decision = (id: number, status: number, choice: string, reason: string) => call(`/patients/match-candidates/${id}`, status,
    { method: "PATCH", token: reviewerToken, data: { decision: choice, reason } });
  await decision(first.id, 400, "confirm", " ");
  await reviewerPermission(false);
  await decision(first.id, 403, "confirm", "Stale authorization");
  await call("/patients/match-candidates", 200, { token: reviewerToken });
  await reviewerPermission(true);
  await decision(conflict.id, 200, "reject", "Conflicting dates of birth");
  await decision(chain.id, 200, "confirm", "Fixture pair shares identifying evidence");
  const confirmed = await decision(first.id, 200, "confirm", "Facility records verified");
  assert.deepEqual(confirmed.body.merge, { survivor: patientIds[0], absorbed: patientIds[1] });
  await decision(first.id, 409, "reject", "Already reviewed");
  const prior = await call(`/patients?id=${patientIds[4]}`, 200, { token: reviewerToken });
  assert.equal(prior.body.items[0].patientId, patientIds[0]);
  assert.deepEqual(prior.body.items[0].facilityIds, [facilityA, facilityB, facilityC]);
  const byAlias = await call(`/patients?name=Johnny&facilityId=${facilityB}`, 200, { token: reviewerToken });
  assert.deepEqual(byAlias.body.items.map((item: { patientId: number }) => item.patientId), [patientIds[0]]);
  const timeline = await call(`/patients/${patientIds[4]}/timeline?limit=2`, 200, { token: reviewerToken });
  assert.equal(timeline.body.patientId, patientIds[0]);
  assert.deepEqual(timeline.body.items.map((item: { eventType: string }) => item.eventType), ["appointment", "encounter"]);
  const older = await call(`/patients/${patientIds[0]}/timeline?cursor=${timeline.body.nextCursor}`, 200, { token: reviewerToken });
  assert.deepEqual(older.body.items.map((item: { eventType: string }) => item.eventType), ["dispense", "observation"]);
  assert.equal(older.body.items[1].facilityId, facilityB);
  assert.equal(older.body.items[1].receivedAt, "2025-04-10");
  assert.equal(older.body.items[1].patientSourceId, sourceIds[1]);
  assert.equal(older.body.nextCursor, null);

  await runScan(() => ({ firstNamePoints: 0, lastNamePoints: 0, exactFullName: false }));
  const rejected = await call("/patients/match-candidates?status=rejected", 200, { token: reviewerToken });
  assert.equal(rejected.body.items[0].id, conflict.id);
  assert.equal(rejected.body.items[0].reason, "Conflicting dates of birth");
  const [audit] = await pool.execute<RowDataPacket[]>(`SELECT event_type FROM audit_events
    WHERE actor_account_id = ? AND event_type LIKE 'match_%' ORDER BY audit_id`, [reviewerId]);
  assert.equal(rejected.body.items[0].score, 20);
  assert.deepEqual(audit.map((row) => row.event_type), ["match_scan_requested", "match_scan_requested", "match_rejected",
    "match_confirmed", "match_confirmed", "match_scan_requested"]);
  await refresh(401, viewer.cookie);
  await refresh(401, reviewer.cookie);
});
