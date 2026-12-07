import type { Readable } from "node:stream";
import { columns } from "./contract.ts";
import type { Entity, InputFormat } from "./contract.ts";

const recordLimit = 256 * 1024;
export class InputSyntaxError extends Error {}
export type InputRecord = { ordinal: number; value: unknown; wrongColumnCount?: boolean };

async function* utf8(input: Readable) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  function decode(chunk?: Uint8Array) {
    try {
      return decoder.decode(chunk, { stream: chunk !== undefined });
    } catch (error) {
      throw new InputSyntaxError("Source file contains invalid UTF-8", { cause: error });
    }
  }
  for await (const chunk of input) yield decode(chunk as Buffer);
  yield decode();
}

async function* csvRows(input: Readable) {
  let fields: string[] = [];
  let field = "";
  let state: "field" | "quoted" | "closing-quote" = "field";
  let size = 0;
  let ignoreNewline = false;

  for await (const chunk of utf8(input)) {
    for (const char of chunk) {
      if (ignoreNewline) {
        ignoreNewline = false;
        if (char === "\n") continue;
      }
      if (++size > recordLimit) throw new InputSyntaxError("CSV record exceeds the size limit");
      if (state === "quoted") {
        if (char === '"') state = "closing-quote";
        else field += char;
        continue;
      }
      if (char === '"') {
        if (state === "closing-quote") field += char;
        else if (field) throw new InputSyntaxError("Unexpected quote in a CSV field");
        state = "quoted";
      } else if (char === ",") {
        fields.push(field);
        field = "";
        state = "field";
      } else if (char === "\n" || char === "\r") {
        fields.push(field);
        yield fields;
        fields = [];
        field = "";
        size = 0;
        state = "field";
        ignoreNewline = char === "\r";
      } else {
        if (state === "closing-quote") throw new InputSyntaxError("Unexpected text after a quoted CSV field");
        field += char;
      }
    }
  }
  if (state === "quoted") throw new InputSyntaxError("Unterminated CSV field");
  if (size > 0) yield [...fields, field];
}

async function* jsonRows(input: Readable): AsyncGenerator<InputRecord> {
  let opened = false;
  let closed = false;
  let needsValue = false;
  let token = "";
  let quoted = false;
  let escaped = false;
  let depth = 0;
  let ordinal = 0;

  for await (const chunk of utf8(input)) {
    for (const char of chunk) {
      const whitespace = char === " " || char === "\t" || char === "\r" || char === "\n";
      if (!opened) {
        if (whitespace) continue;
        if (char !== "[") throw new InputSyntaxError("JSON imports require a top-level array");
        opened = true;
        continue;
      }
      if (closed) {
        if (!whitespace) throw new InputSyntaxError("Unexpected content after the JSON array");
        continue;
      }
      if (!token && whitespace) continue;
      if (!quoted && depth === 0 && (char === "," || char === "]")) {
        if (token) {
          let value: unknown;
          try {
            value = JSON.parse(token);
          } catch (error) {
            throw new InputSyntaxError(`Invalid JSON at record ${ordinal + 1}`, { cause: error });
          }
          yield { ordinal: ++ordinal, value };
        } else if (char === "," || needsValue) {
          throw new InputSyntaxError("Missing value in the JSON array");
        }
        token = "";
        closed = char === "]";
        needsValue = !closed;
        continue;
      }

      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') {
        quoted = true;
      } else if (char === "{" || char === "[") {
        depth++;
      } else if (char === "}" || char === "]") {
        if (--depth < 0) throw new InputSyntaxError("Unexpected closing delimiter in JSON");
      }
      token += char;
      if (token.length > recordLimit) throw new InputSyntaxError("JSON record exceeds the size limit");
    }
  }
  if (!closed) throw new InputSyntaxError("Unterminated JSON array");
}

export async function* readRecords(input: Readable, format: InputFormat, entity: Entity): AsyncGenerator<InputRecord> {
  if (format === "json") {
    yield* jsonRows(input);
    return;
  }
  const expected = columns[entity];
  let ordinal = -1;
  for await (const row of csvRows(input)) {
    ordinal++;
    if (ordinal === 0) {
      if (row.length !== expected.length || expected.some((name, index) => row[index] !== name)) {
        throw new InputSyntaxError(`CSV header does not match ${entity}`);
      }
    } else {
      yield {
        ordinal,
        value: Object.fromEntries(expected.map((name, index) => [name, row[index]])),
        wrongColumnCount: row.length !== expected.length,
      };
    }
  }
  if (ordinal < 0) throw new InputSyntaxError("CSV is missing its header");
}
