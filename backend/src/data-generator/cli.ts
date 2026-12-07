import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createPlan, profiles } from "./config.ts";
import type { Profile, Rates } from "./config.ts";
import { generateDataset } from "./generate.ts";

const help = `Usage: npm run generate:data -- [options]
  --profile fixture|development|full   Default fixture
  --seed NUMBER                        Default 42
  --name DIRECTORY                     Default <profile>-seed-<seed> under data/generated
  --duplicate-rate FRACTION            Default 0.05 of patient source rows
  --missing-contact-rate FRACTION      Default 0.10 of patient source rows
  --demographic-conflict-rate FRACTION Default 0.03 of patient source rows, up to the duplicate rate
  --late-observation-rate FRACTION     Default 0.10 of raw observations
  --overlap-rate FRACTION              Default 0.15 of medication dispenses
  --invalid-observation-rate FRACTION  Default 0.02 of raw observations
  --help`;

const rateOptions = {
  "duplicate-rate": "duplicates",
  "missing-contact-rate": "missingContact",
  "demographic-conflict-rate": "demographicConflicts",
  "late-observation-rate": "lateObservations",
  "overlap-rate": "overlappingDispenses",
  "invalid-observation-rate": "invalidObservations",
} as const;

async function main() {
  const { values } = parseArgs({
    options: {
      profile: { type: "string", default: "fixture" },
      seed: { type: "string", default: "42" },
      name: { type: "string" },
      "duplicate-rate": { type: "string" },
      "missing-contact-rate": { type: "string" },
      "demographic-conflict-rate": { type: "string" },
      "late-observation-rate": { type: "string" },
      "overlap-rate": { type: "string" },
      "invalid-observation-rate": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.info(help);
    return;
  }
  if (!Object.hasOwn(profiles, values.profile)) throw new Error(`Unknown profile: ${values.profile}`);
  if (!/^\d+$/.test(values.seed)) throw new Error("The seed must be an unsigned 32-bit integer");
  const overrides: Partial<Rates> = {};
  for (const option of Object.keys(rateOptions) as (keyof typeof rateOptions)[]) {
    const value = values[option];
    if (value !== undefined) {
      if (!value.trim()) throw new Error(`--${option} needs a fraction between 0 and 1`);
      overrides[rateOptions[option]] = Number(value);
    }
  }
  const plan = createPlan(values.profile as Profile, Number(values.seed), overrides);
  const name = values.name ?? `${plan.profile}-seed-${plan.seed}`;
  if (!/^[a-z\d][a-z\d_-]*$/i.test(name)) throw new Error("Use a simple directory name for --name");
  const root = fileURLToPath(new URL("../../../data/generated/", import.meta.url));
  const directory = join(root, name);
  await mkdir(root, { recursive: true });

  const started = performance.now();
  const manifest = await generateDataset(directory, plan);
  const records = Object.values(manifest.record_counts).reduce((total, count) => total + count, 0);
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  console.info(`Generated ${records.toLocaleString("en-US")} CSV rows in ${seconds}s at ${directory}`);
  console.info(`Peak process RSS ${(process.resourceUsage().maxRSS / 1024).toFixed(1)} MiB`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
