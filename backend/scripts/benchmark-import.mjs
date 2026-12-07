import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { once } from "node:events";
import { platform, version } from "node:process";
import { availableParallelism, cpus, freemem, totalmem, version as osVersion } from "node:os";
import { performance } from "node:perf_hooks";
import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { parseEnv, promisify } from "node:util";
import { createConnection } from "mysql2/promise";

const exec = promisify(execFile);
const entities = ["facilities", "source_patients", "encounters", "observations", "medication_dispenses", "appointments"];
const database = "healthiq_benchmark";
const host = "127.0.0.1";
const mysqlBase = "C:/Program Files/MySQL/MySQL Server 8.4";
const bufferMiB = 256;
const workerPeak = "BENCHMARK_PEAK_RSS_KIB=";
const measureWorker = "data:text/javascript," + encodeURIComponent(
  "process.on('exit', () => console.info('" + workerPeak + "' + process.resourceUsage().maxRSS));",
);

async function openPort() {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done, fail) => server.close((error) => error ? fail(error) : done()));
  return port;
}

async function waitFor(action, message, duration = 45_000) {
  const deadline = Date.now() + duration;
  while (Date.now() < deadline) {
    try {
      const result = await action();
      if (result) return result;
    } catch {
      // An owned child may take a moment to accept requests.
    }
    await setTimeout(300);
  }
  throw new Error(message);
}

async function initializeAccount(port, envPath) {
  const root = await waitFor(() => createConnection({ host, port, user: "root", connectTimeout: 1000 }),
    "The isolated MySQL server is unavailable");
  try {
    const password = randomBytes(24).toString("hex");
    const credentials = {
      DB_HOST: host, DB_PORT: String(port), DB_NAME: database, DB_USER: "benchmark_runner", DB_PASSWORD: password,
      HOST: host, PORT: String(await openPort()), AUTH_JWT_SECRET: randomBytes(32).toString("hex"),
      IMPORT_ADMIN_TOKEN: randomBytes(32).toString("hex"), NODE_ENV: "development",
    };
    await root.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [randomBytes(32).toString("hex")]);
    await root.query("CREATE DATABASE healthiq_benchmark CHARACTER SET utf8mb4");
    await root.query("CREATE USER 'benchmark_runner'@'127.0.0.1' IDENTIFIED BY ?", [password]);
    await root.query("GRANT ALL PRIVILEGES ON healthiq_benchmark.* TO 'benchmark_runner'@'127.0.0.1'");
    await root.query("GRANT SHUTDOWN ON *.* TO 'benchmark_runner'@'127.0.0.1'");
    await writeFile(envPath, Object.entries(credentials).map(([key, value]) => key + "=" + value).join("\n") + "\n", { flag: "wx" });
    return credentials;
  } finally { await root.end(); }
}

async function main() {
  const [directory, dataset = "../data/generated/full-seed-42"] = process.argv.slice(2);
  assert.ok(directory && platform === "win32", "Pass an initialized benchmark directory on Windows");
  const run = await realpath(directory);
  assert.equal(dirname(run), await realpath("../.local"));
  assert.match(run, /m8-benchmark-[^\\/]+$/);
  const envPath = join(run, "benchmark.env");
  const datasetDirectory = await realpath(dataset);
  const manifest = JSON.parse(await readFile(join(datasetDirectory, "dataset_manifest.json"), "utf8"));
  assert.equal(manifest.profile, "full");
  assert.ok(Number.isSafeInteger(manifest.seed) && manifest.seed >= 0);
  const previous = existsSync(envPath) ? parseEnv(await readFile(envPath, "utf8")) : null;
  const dbPort = previous ? Number(previous.DB_PORT) : await openPort();
  assert.notEqual(dbPort, 3306);

  const mysql = spawn(mysqlBase + "/bin/mysqld.exe", [
    "--no-defaults", "--basedir=" + mysqlBase, "--datadir=" + join(run, "mysql"), "--bind-address=" + host,
    "--port=" + dbPort, "--mysqlx=0", "--skip-log-bin", "--innodb-buffer-pool-size=" + bufferMiB + "M",
    "--log-error=" + join(run, "mysql.log"),
  ], { windowsHide: true, stdio: "ignore" });
  const mysqlExit = once(mysql, "close");
  let server, credentials;
  try {
    credentials = previous ?? await initializeAccount(dbPort, envPath);
    assert.equal(credentials.DB_NAME, database);
    const env = { ...process.env, ...credentials, HEALTHIQ_ENV_FILE: envPath, IMPORT_UPLOAD_DIR: join(run, "uploads") };
    const connect = () => createConnection({ host, port: dbPort, database,
      user: credentials.DB_USER, password: credentials.DB_PASSWORD, connectTimeout: 2000 });
    const connection = await waitFor(connect, "Benchmark credentials could not connect");
    const [[settings]] = await connection.query("SELECT VERSION() AS mysql, @@innodb_buffer_pool_size AS bufferPoolBytes, @@innodb_flush_log_at_trx_commit AS flushAtCommit, @@log_bin AS binaryLog");
    await connection.end();
    const { stdout: migrated } = await exec(process.execPath, ["src/db/migrate.ts"], { env, windowsHide: true });
    console.info(migrated.trim());
    server = spawn(process.execPath, ["src/http/server.ts"], { env, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    server.stdout.on("data", () => {});
    const base = "http://" + host + ":" + credentials.PORT + "/api";
    const origin = { Authorization: "Bearer " + credentials.IMPORT_ADMIN_TOKEN };
    await waitFor(async () => (await fetch(base + "/ready")).ok, "Benchmark API did not become ready");
    const reportPath = join(run, "import-results.json");
    const report = existsSync(reportPath) ? JSON.parse(await readFile(reportPath, "utf8")) : {
      startedAt: new Date().toISOString(), environment: {
        os: osVersion(), cpu: cpus()[0]?.model, logicalProcessors: availableParallelism(), totalRamBytes: totalmem(),
        freeRamBytesAtStart: freemem(), node: version, ...settings,
      }, dataset: { seed: manifest.seed, profile: manifest.profile }, imports: [],
    };
    const persist = () => writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
    assert.equal(report.dataset.seed, manifest.seed);
    await persist();

    async function readJob(id) {
      const response = await fetch(base + "/imports/" + id, { headers: origin, signal: AbortSignal.timeout(30_000) });
      assert.equal(response.status, 200);
      return response.json();
    }

    for (const entity of entities) {
      if (report.imports.some((item) => item.entity === entity)) continue;
      const filename = entity + ".csv";
      const file = join(datasetDirectory, filename);
      const expected = manifest.files[filename];
      const { size } = await stat(file);
      assert.equal(size, expected.bytes);
      const started = performance.now();
      const upload = await fetch(base + "/imports?source=m8-full-seed-" + manifest.seed + "&entity=" + entity, {
        method: "POST",
        headers: { ...origin, "X-File-Name": filename, "Content-Type": "text/csv", "Content-Length": String(size) },
        body: Readable.toWeb(createReadStream(file)), duplex: "half", signal: AbortSignal.timeout(300_000),
      });
      assert.ok(upload.ok, filename + " upload returned HTTP " + upload.status);
      const { id } = await upload.json();
      const uploadSeconds = (performance.now() - started) / 1000;
      console.info(JSON.stringify({ stage: "import", entity, jobId: id, uploadSeconds, expectedRows: expected.rows }));
      let job = await readJob(id);
      assert.equal(job.sha256, expected.sha256);
      const workStarted = performance.now();
      const peaks = [];
      while (job.status !== "succeeded") {
        if (job.status === "failed") throw new Error(filename + " failed with " + job.error_code);
        if (job.status === "running") {
          await setTimeout(31_000);
        }
        const worker = spawn(process.execPath, ["--import", measureWorker, "src/imports/worker.ts", "--once"],
          { env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
        const exited = once(worker, "close");
        let stdout = "";
        worker.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
        let last = job.processed_rows;
        const interval = setInterval(() => {
          void readJob(id).then((current) => {
            if (current.processed_rows !== last) {
              last = current.processed_rows;
              console.info(JSON.stringify({ stage: "progress", entity, processed: last, expected: expected.rows }));
            }
          }).catch(() => {});
        }, 25_000);
        try { await exited; } finally { clearInterval(interval); }
        const peak = Number(stdout.match(new RegExp(workerPeak + "([0-9]+)"))?.[1]);
        if (Number.isFinite(peak)) peaks.push(peak);
        job = await readJob(id);
        if (job.status === "queued") await setTimeout(5000);
      }
      const workerSeconds = (performance.now() - workStarted) / 1000;
      assert.equal(job.processed_rows, expected.rows);
      assert.equal(job.rejected_rows, entity === "observations" ? manifest.observation_counts.invalid : 0);
      assert.equal(job.skipped_rows, 0);
      const result = { entity, jobId: id, bytes: size, sha256: job.sha256, uploadSeconds, workerSeconds,
        elapsedSeconds: (performance.now() - started) / 1000, peakRssMiB: peaks.length ? Math.max(...peaks) / 1024 : null,
        processed: job.processed_rows, inserted: job.inserted_rows, rejected: job.rejected_rows,
        skipped: job.skipped_rows, attempts: job.attempts };
      report.imports.push(result);
      await persist();
      console.info(JSON.stringify({ stage: "import finished", ...result }));
    }
    if (!report.importFinishedAt) {
      report.importFinishedAt = new Date().toISOString();
      report.elapsedSeconds = (Date.parse(report.importFinishedAt) - Date.parse(report.startedAt)) / 1000;
      await persist();
    }
    console.info(JSON.stringify({ stage: "all imports finished", report: reportPath, elapsedSeconds: report.elapsedSeconds }));
    while (!existsSync(join(run, "finish"))) await setTimeout(2000);
  } finally {
    server?.kill();
    if (credentials) {
      try {
        const connection = await createConnection({ host, port: dbPort, user: credentials.DB_USER, password: credentials.DB_PASSWORD });
        await connection.query("SHUTDOWN");
        await connection.end();
      } catch { mysql.kill(); }
    } else mysql.kill();
    await mysqlExit.catch(() => {});
  }
}

main().catch((error) => {
  console.error("Benchmark failed:", error.code ?? error.message);
  process.exitCode = 1;
});
