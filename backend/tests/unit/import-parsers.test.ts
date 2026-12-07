import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { columns } from "../../src/imports/contract.ts";
import { InputSyntaxError, readRecords } from "../../src/imports/read-records.ts";
import type { InputRecord } from "../../src/imports/read-records.ts";
import { validateRecord } from "../../src/imports/validate.ts";

function chunked(text: string) {
  return Readable.from([...Buffer.from(text)].map((byte) => Buffer.of(byte)));
}

async function collect(records: AsyncIterable<InputRecord>) {
  const result: InputRecord[] = [];
  for await (const record of records) result.push(record);
  return result;
}

test("CSV reads quoted records across UTF-8 and CRLF boundaries and reports bad field counts", async () => {
  const csv = `\uFEFF${columns.facilities.join(",")}\r\nF001,"Café, ""North""\r\nAnnex",North,Clinic\r\nF002,Short`;
  const rows = await collect(readRecords(chunked(csv), "csv", "facilities"));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].value, {
    facility_id: "F001", facility_name: 'Café, "North"\r\nAnnex', region: "North", facility_type: "Clinic",
  });
  assert.equal(rows[1].ordinal, 2);
  const badRow = validateRecord("facilities", rows[1]);
  assert.ok(!badRow.ok);
  assert.equal(badRow.code, "CSV_COLUMN_COUNT");
  await assert.rejects(collect(readRecords(chunked("x\n"), "csv", "facilities")), InputSyntaxError);
  await assert.rejects(
    collect(readRecords(chunked(`${columns.facilities.join(",")}\nF001,"unfinished`), "csv", "facilities")),
    InputSyntaxError,
  );
});

test("JSON array framing preserves delimiters inside escaped strings and rejects incomplete syntax", async () => {
  const input = [{ facility_id: 'A],"["B', nested: [{ value: ",]" }] }, null, 4];
  const records = await collect(readRecords(chunked(JSON.stringify(input)), "json", "facilities"));
  assert.deepEqual(records.map((row) => row.value), input);
  for (const invalid of ["{}", "[1,]", "[1]x", "[null", "[,]", "[{\"a\":1]"]) {
    await assert.rejects(collect(readRecords(chunked(invalid), "json", "facilities")), InputSyntaxError);
  }
});

test("observation validation recognizes benchmark reject codes and calendar dates", () => {
  const base = {
    observation_id: "O1", encounter_id: "E1", test_code: "HBA1C", unit: "%", value_numeric: "8.4",
    observed_at: "2026-11-01", received_at: "",
  };
  const check = (changes: Partial<typeof base>) => validateRecord("observations", {
    ordinal: 1, value: { ...base, ...changes },
  });
  assert.ok(check({}).ok);
  for (const [changes, code] of [
    [{ value_numeric: "" }, "MISSING_NUMERIC_VALUE"],
    [{ test_code: "CREAT", unit: "mmHg" }, "UNIT_NOT_ALLOWED_FOR_CODE"],
    [{ value_numeric: "Infinity" }, "INVALID_NUMERIC_VALUE"],
    [{ observed_at: "2026-11-02" }, "FUTURE_OBSERVATION"],
    [{ observed_at: "2025-02-30" }, "INVALID_DATE"],
  ] as const) {
    const result = check(changes);
    assert.ok(!result.ok);
    assert.equal(result.code, code);
  }
});
