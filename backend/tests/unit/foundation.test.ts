import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { readServerConfig } from "../../src/config/env.ts";
import { createApp } from "../../src/http/app.ts";

test("configuration validates required values and numeric limits", () => {
  const env = {
    DB_HOST: "127.0.0.1",
    DB_USER: "test",
    DB_PASSWORD: " fake test password ",
    DB_NAME: "healthiq_test",
  };
  const config = readServerConfig(env);
  assert.equal(config.port, 4000);
  assert.equal(config.database.port, 3306);
  assert.equal(config.database.connectionLimit, 5);
  assert.equal(config.database.password, env.DB_PASSWORD);
  assert.throws(() => readServerConfig({ ...env, DB_USER: " " }), /DB_USER is required/);
  assert.throws(() => readServerConfig({ ...env, DB_PORT: "3306abc" }), /DB_PORT must be an integer/);
  assert.throws(() => readServerConfig({ ...env, DB_POOL_SIZE: "101" }), /DB_POOL_SIZE must be an integer/);
});

test("liveness stays healthy during a database failure and readiness recovers", async (t) => {
  let available = false;
  let reads = 0;
  const checkDatabase = async () => {
    reads++;
    if (!available) throw new Error("Internal DB details");
  };
  const noLog = () => undefined;
  const app = createApp({ checkDatabase, logger: { info: noLog, warn: noLog, error: noLog } });
  const server = createServer(app).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;

  const live = await fetch(`${url}/api/health`);
  assert.equal(live.status, 200);
  assert.equal((await live.json()).status, "ok");
  assert.equal(reads, 0);

  const down = await fetch(`${url}/api/ready`);
  assert.equal(down.status, 503);
  assert.equal(down.headers.get("cache-control"), "no-store");
  assert.ok(down.headers.get("x-request-id"));
  assert.deepEqual(await down.json(), { status: "unavailable", database: "unavailable" });

  available = true;
  const up = await fetch(`${url}/api/ready`);
  assert.equal(up.status, 200);
  assert.deepEqual(await up.json(), { status: "ready", database: "reachable" });
});

test("malformed JSON receives a stable error without the request body", async (t) => {
  const noLog = () => undefined;
  const app = createApp({
    checkDatabase: async () => undefined,
    logger: { info: noLog, warn: noLog, error: noLog },
  });
  const server = createServer(app).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"test-value":',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: { code: "INVALID_JSON", message: "Request body is not valid JSON" },
  });
});
