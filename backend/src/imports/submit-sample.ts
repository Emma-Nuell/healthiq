import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { Readable } from "node:stream";
import { loadEnvironment, readImportConfig, readServerConfig } from "../config/env.ts";
import { columns } from "./contract.ts";

async function main() {
  const env = loadEnvironment();
  const { token } = readImportConfig(env);
  if (!token) throw new Error("Configure IMPORT_ADMIN_TOKEN in the API and in the local sample uploader");
  const { port } = readServerConfig(env);
  const api = `http://127.0.0.1:${port}/api`;
  const authorization = { Authorization: `Bearer ${token}` };
  const root = new URL("../../../data/", import.meta.url);

  for (const entity of Object.keys(columns)) {
    const filename = `${entity}.csv`;
    const file = new URL(filename, root);
    const { size } = await stat(file);
    const options: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        ...authorization, "X-File-Name": filename, "Content-Type": "text/csv", "Content-Length": String(size),
      },
      body: Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>,
      duplex: "half",
      signal: AbortSignal.timeout(60_000),
    };
    const submission = await fetch(`${api}/imports?source=assessment-sample&entity=${entity}`, options);
    if (!submission.ok) throw new Error(`${filename} upload returned HTTP ${submission.status}`);
    const { id, reused } = await submission.json();
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("The API did not return a valid import ID");

    const deadline = Date.now() + 10 * 60_000;
    while (true) {
      const response = await fetch(`${api}/imports/${id}`, { headers: authorization, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Status for import ${id} returned HTTP ${response.status}`);
      const job = await response.json();
      if (job.status === "failed") throw new Error(`${filename} import ${id} failed (${job.error_code}): ${job.error_message}`);
      if (job.status === "succeeded") {
        console.info({
          filename, jobId: id, reused, processed: job.processed_rows, accepted: job.accepted_rows,
          inserted: job.inserted_rows, skipped: job.skipped_rows, rejected: job.rejected_rows,
        });
        break;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for import ${id}`);
      await setTimeout(500);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Sample import failed");
  process.exitCode = 1;
});
