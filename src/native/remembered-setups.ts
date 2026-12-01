// Owns "which repo-file setup command lists a person approved, per Pond" (`remembered-setups.json` in the support dir),
// as hashes of the exact ordered command strings. Must not touch the store's schema, remember a decline, or run anything.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../utils/json-file.js";

/** The most approved lists kept per Pond; the oldest drop first. */
export const REMEMBERED_PER_POND = 20;

export function commandListHash(commands: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(commands)).digest("hex");
}

export class RememberedSetups {
  private readonly file: string;

  constructor(supportDir: string) {
    this.file = path.join(supportDir, "remembered-setups.json");
  }

  /** A missing or damaged file remembers nothing. */
  private read(): Record<string, string[]> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      const out: Record<string, string[]> = {};
      for (const [pond, list] of Object.entries(parsed)) {
        if (Array.isArray(list)) out[pond] = list.filter((h): h is string => typeof h === "string");
      }
      return out;
    } catch {
      return {};
    }
  }

  has(pondId: string, commands: readonly string[]): boolean {
    return (this.read()[pondId] ?? []).includes(commandListHash(commands));
  }

  /** An allowed request records its list. */
  add(pondId: string, commands: readonly string[]): void {
    const all = this.read();
    const hash = commandListHash(commands);
    const kept = (all[pondId] ?? []).filter((h) => h !== hash);
    all[pondId] = [...kept, hash].slice(-REMEMBERED_PER_POND);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file, all, { mode: 0o600 });
  }
}
