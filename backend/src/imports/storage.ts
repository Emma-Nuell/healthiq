import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { databaseErrorCode } from "../db/mysql.ts";

export type StoredUpload = { key: string; sha256: Buffer; bytes: number };

export interface UploadStore {
  save(input: Readable): Promise<StoredUpload>;
  open(key: string): Readable | Promise<Readable>;
}

export class UploadTooLarge extends Error {}

export function localUploadStore(directory: string, maxBytes: number): UploadStore {
  return {
    async save(input) {
      await mkdir(directory, { recursive: true });
      const temporary = join(directory, `${randomUUID()}.part`);
      const hash = createHash("sha256");
      let bytes = 0;

      async function* hashedInput() {
        for await (const part of input.iterator({ destroyOnReturn: false })) {
          const block: Buffer = Buffer.isBuffer(part) ? part : Buffer.from(part);
          bytes += block.length;
          if (bytes > maxBytes) throw new UploadTooLarge("Upload exceeds the configured size limit");
          hash.update(block);
          yield block;
        }
      }

      try {
        await pipeline(
          Readable.from(hashedInput(), { objectMode: false }),
          createWriteStream(temporary, { flags: "wx", flush: true }),
        );
        const sha256 = hash.digest();
        const key = sha256.toString("hex");
        try {
          await link(temporary, join(directory, key));
        } catch (error) {
          if (databaseErrorCode(error) !== "EEXIST") throw error;
        }
        return { key, sha256, bytes };
      } finally {
        await rm(temporary, { force: true });
      }
    },
    open(key) {
      if (!/^[a-f\d]{64}$/.test(key)) throw new Error("Invalid local file key");
      return createReadStream(join(directory, key));
    },
  };
}
