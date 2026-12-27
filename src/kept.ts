import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deserialize, serialize } from "node:v8";
import { KEPT, remove } from "./scratch.js";

export const hashOf = (content: string | Uint8Array) => createHash("sha1").update(content).digest("hex");

/** Results that later runs use again, on the disk. Of more than `limit` bytes the oldest go. */
export class Kept<Value> {
  private readonly folder: string;
  private tidied = 0;

  constructor(
    name: string,
    private readonly limit: number,
  ) {
    this.folder = path.join(KEPT, name);
  }

  get(key: string): Value | undefined {
    try {
      return deserialize(readFileSync(path.join(this.folder, key)));
    } catch {
      // Not there, or cut off.
      return;
    }
  }

  set(key: string, value: Value): void {
    const file = path.join(this.folder, key);
    try {
      // It holds the project's code, and others may use this machine, too.
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.${process.pid}`, serialize(value));
      renameSync(`${file}.${process.pid}`, file);
      // Looking at every file for every one that is written would take longer than the work it saves.
      if (Date.now() - this.tidied > 60_000) this.tidy();
    } catch {
      // A full disk, for example: the next run does the work again.
    }
  }

  private tidy(): void {
    this.tidied = Date.now();
    const files = readdirSync(this.folder).map((name) => path.join(this.folder, name));
    let bytes = 0;
    for (const { file, size } of files
      .map((file) => ({ file, ...statSync(file) }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs))
      if ((bytes += size) > this.limit) remove(file);
  }
}
