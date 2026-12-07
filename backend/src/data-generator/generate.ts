import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { GenerationPlan } from "./config.ts";
import { invalidReasons, referenceDate, sourceTables } from "./rows.ts";
import type { InvalidReason } from "./rows.ts";

const blockSize = 64 * 1024;

function csvField(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function writeCsv(path: string, header: string, rows: Iterable<readonly (string | number)[]>) {
  const hash = createHash("sha256");
  let rowCount = 0;
  let bytes = 0;

  function* blocks() {
    let block = header + "\n";
    for (const row of rows) {
      block += row.map(csvField).join(",") + "\n";
      rowCount++;
      if (block.length >= blockSize) {
        yield Buffer.from(block);
        block = "";
      }
    }
    if (block) yield Buffer.from(block);
  }

  function* hashedBlocks() {
    for (const block of blocks()) {
      hash.update(block);
      bytes += block.length;
      yield block;
    }
  }

  await pipeline(
    Readable.from(hashedBlocks(), { objectMode: false, highWaterMark: blockSize }),
    createWriteStream(path, { flags: "wx", highWaterMark: blockSize }),
  );
  return { rows: rowCount, bytes, sha256: hash.digest("hex") };
}

export async function generateDataset(directory: string, plan: GenerationPlan) {
  try {
    await mkdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Output already exists: ${directory}. Choose a new --name.`, { cause: error });
    }
    throw error;
  }
  const rejected = Object.fromEntries(invalidReasons.map((reason) => [reason, 0])) as Record<InvalidReason, number>;
  const files: Record<string, Awaited<ReturnType<typeof writeCsv>>> = {};

  for (const [table, header, rows] of sourceTables(plan, rejected)) {
    const filename = `${table}.csv`;
    const result = await writeCsv(join(directory, filename), header, rows);
    if (result.rows !== plan.counts[table]) throw new Error(`Incorrect count in ${filename}`);
    files[filename] = result;
  }
  const invalid = Object.values(rejected).reduce((total, count) => total + count, 0);
  if (invalid !== plan.anomalies.invalidObservations) throw new Error("Incorrect invalid observation count");

  const manifest = {
    schema_version: 1,
    profile: plan.profile,
    seed: plan.seed,
    reference_date: referenceDate,
    record_counts: plan.counts,
    distinct_simulated_people: plan.people,
    anomaly_rates: plan.rates,
    anomaly_counts: plan.anomalies,
    observation_counts: {
      accepted: plan.counts.observations - invalid,
      invalid,
      invalid_by_reason: rejected,
    },
    files,
  };
  const pendingManifest = join(directory, "dataset_manifest.json.tmp");
  await writeFile(pendingManifest, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await rename(pendingManifest, join(directory, "dataset_manifest.json"));
  return manifest;
}
