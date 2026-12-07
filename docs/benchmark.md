# Full scale benchmark

The M8 benchmark uses the full synthetic profile with seed 42 and the benchmark reference date 2026-11-01. Its manifest specifies 11,950,030 records across six files, including 160,000 deliberate observation rejects. The run checks each uploaded file's byte count and SHA-256 digest against the manifest, then compares the completed job counts with the database and reject ledger.

## Reproduce the run

Use Node 22 and the local MySQL 8.4 installation on Windows. If needed, generate the dataset with `npm.cmd --prefix backend run generate:data -- --profile full --seed 42`. From the repository root, initialize a workspace-local MySQL directory. The scripts create a dedicated schema and start MySQL and the API on separate loopback ports.

```powershell
$benchmarkDir = Join-Path (Get-Location) ('.local/m8-benchmark-' + [guid]::NewGuid().ToString('N'))
$benchmarkData = Join-Path $benchmarkDir 'mysql'
$benchmarkMysql = 'C:/Program Files/MySQL/MySQL Server 8.4'
New-Item -ItemType Directory -Path $benchmarkData
& "$benchmarkMysql/bin/mysqld.exe" --no-defaults --initialize-insecure "--basedir=$benchmarkMysql" "--datadir=$benchmarkData" --console
Set-Location backend
node scripts/benchmark-import.mjs $benchmarkDir
```

The import harness uploads one file at a time to the normal Express import API and runs the standard import worker for each job. It measures upload wall time, worker wall time including retries, total elapsed time, and peak worker RSS. It writes completed measurements to `import-results.json` after each file. Run the query script in a second backend terminal once the harness reports that all imports have finished. Set `$benchmarkDir` to that same run directory in the second terminal.

```powershell
node scripts/benchmark-queries.mjs $benchmarkDir --candidate-index
New-Item -ItemType File -Path (Join-Path $benchmarkDir 'finish')
```

The finish marker lets the first terminal stop the owned services and retain the dataset and evidence. The query script uses a temporary named account within the benchmark schema. It runs five warm-ups followed by 60 requests for each read workload, with four concurrent requests. Timings include the HTTP response and JSON parsing. The script measures one cohort execution separately. It saves full `EXPLAIN ANALYZE` plans and captures the API and MySQL peak working sets on Windows when their process IDs are available. The optional candidate index is built after baseline measurements in the benchmark schema. Use a fresh run directory for an independent baseline.

## Measured results

**Full profile, seed 42.** The import processed **11,950,030 rows**, inserted **11,790,030**, and recorded **160,000 rejects** with 0 skips. The six destination table counts and the reject ledger reconciled with the import jobs.

### Environment

- Windows 11 Home Single Language with Intel(R) Core(TM) i5-10210U CPU @ 1.60GHz, 8 logical processors, and 7.83 GiB RAM.
- Node v22.23.2 with MySQL 8.4.13 on loopback. The isolated server used a 256 MiB InnoDB buffer pool, flush-at-commit 1, and binary logging off.
- 673.54 MiB across six source files. The import ran from 2026-12-01T11:49:46.869Z to 2026-12-01T12:18:35.176Z UTC.

### Import

| Entity | Processed | Inserted | Rejected | Upload s | Worker s | Worker rows/s | Peak worker RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| facilities | 30 | 30 | 0 | 0.04 | 0.41 | 73 | 74.38 |
| source_patients | 250,000 | 250,000 | 0 | 0.22 | 27.82 | 8,987 | 118.77 |
| encounters | 2,000,000 | 2,000,000 | 0 | 2.34 | 328.91 | 6,081 | 127.54 |
| observations | 8,000,000 | 7,840,000 | 160,000 | 23.76 | 1,143.82 | 6,994 | 124.88 |
| medication_dispenses | 1,000,000 | 1,000,000 | 0 | 1.12 | 94.23 | 10,612 | 126.64 |
| appointments | 700,000 | 700,000 | 0 | 1.45 | 104.08 | 6,726 | 128.3 |

The import took **1,728.31 seconds** end to end at **6,914 raw rows/s**. The worker peaked at **128.3 MiB RSS**. Observation processing accounted for 67.3% of measured worker time.

Windows recorded a 108.34 MiB API peak working set and a 597.34 MiB MySQL peak working set through the import. These are individual process peaks.

### API latency

| Operation | Requests | p50 ms | p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: |
| /patients?facilityId=F001&limit=50 | 60 | 73.59 | 89.72 | 96.06 |
| /patients/1/timeline?limit=50 | 60 | 8.58 | 11.63 | 15.78 |
| /cohorts/1/results?limit=50 | 60 | 7.28 | 9.49 | 10.68 |

The separate cohort execution returned 12,443 patients in 31,407.94 ms. It evaluated age ? 18 and the latest accepted January 2025 HBA1C ? 8, then persisted the matching rows.

### Query plans

| Query | Client elapsed ms | Execution root actual time ms |
| --- | ---: | ---: |
| patients-facility | 199.92 | 169..169 |
| timeline-observations | 5.52 | 2.67..2.67 |
| timeline-observations-ignore-index | 5,978.43 | 5975..5975 |
| cohort-selection | 26,847.63 | 6.62..26829 |
| cohort-selection-candidate-index | 23,210.55 | 7.73..23192 |

The plan file includes the bound values and full MySQL output for each statement. [Raw execution plans](benchmark-plans.txt)

For patient #1, the timeline observation lookup used the encounter/date index to find 32 observations through eight encounter lookups in 2.67 ms of execution time. The same statement with that index ignored scanned all 7.84 million accepted observations and took 5,975 ms. Both plans returned the same 32 rows.

MySQL used the candidate index on `(encounter_id, test_code, observed_at, observation_id)` for the cohort's lab lookup. The two plans returned the same 12,443 patients. The measured execution time fell from 26.829 to 23.192 seconds, a 13.6% reduction for this comparison. The candidate index took 72.64 seconds to build in the benchmark schema. The revised plan still performed 250,000 dependent lab lookups across two million encounter probes, so the cohort execution remained the longest measured API operation.

The reject ledger contained 22,858 missing numeric values and 22,857 records in each of the six other categories. These were duplicate IDs, future dates, invalid numeric values, wrong units, unknown encounters, and unknown test codes.

### Remaining background work

The benchmark isolated ingestion and the patient and cohort API reads. At the end of measurement the derived-data queue held 281,080 pending keys and 0 failed keys. The deterministic refresh comparison is recorded with M6. [Analytics verification](implementation-plan.md#m6-monitoring-and-analytics-verification)
