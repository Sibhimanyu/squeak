// Owns atomic JSON writes (temp file beside the target, then rename) and tolerant JSON reads for the daemon's stores.
// Must not create directories or invent defaults: each caller keeps its own mkdir and its own value on null.
import fs from "node:fs";
import type { ZodType } from "zod";

export interface WriteJsonOptions {
  /** File mode of the written file (the temp file is created with it, so the target never exists looser). */
  mode: number;
  /** `JSON.stringify` indentation; none by default. */
  space?: number;
  /** End the file with a newline. */
  newline?: boolean;
}

/** Writes `text` to `file` atomically: temp in the same directory, rename over it; the temp is removed on failure. */
export function writeTextAtomic(file: string, text: string, mode: number): void {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text, { mode });
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // nothing more to clean
    }
    throw error;
  }
}

/** Writes `value` as JSON atomically. Throws on failure; the old file is then intact and no temp is left. */
export function writeJsonAtomic(file: string, value: unknown, options: WriteJsonOptions): void {
  const body = JSON.stringify(value, null, options.space);
  writeTextAtomic(file, options.newline ? `${body}\n` : body, options.mode);
}

/** Reads and validates a JSON file. Never throws: null for a missing or unreadable file, bad JSON or a schema mismatch. */
export function readJson<T>(file: string, schema: ZodType<T>): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
