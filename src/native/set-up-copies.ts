// Owns "which working copies Squeak already set up on this Mac, by folder path" (`set-up-copies.json` in the support
// dir). Must not touch the store's schema, run anything, or copy anything; a damaged file reads as nothing recorded.
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../utils/json-file.js";

export class SetUpCopies {
  private readonly file: string;

  constructor(supportDir: string) {
    this.file = path.join(supportDir, "set-up-copies.json");
  }

  private read(): string[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
    } catch {
      return [];
    }
  }

  has(folder: string): boolean {
    return this.read().includes(path.resolve(folder));
  }

  /** A folder (and what is under it) moved: its record follows, so the working copy is not set up a second time. */
  rewritePrefix(from: string, to: string): number {
    const all = this.read();
    const a = path.resolve(from);
    const b = path.resolve(to);
    let n = 0;
    const next = all.map((p) => {
      if (p !== a && !p.startsWith(`${a}${path.sep}`)) return p;
      n += 1;
      return b + p.slice(a.length);
    });
    if (n > 0) writeJsonAtomic(this.file, [...new Set(next)], { mode: 0o600 });
    return n;
  }

  add(folder: string): void {
    const all = this.read();
    const key = path.resolve(folder);
    if (all.includes(key)) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file, [...all, key], { mode: 0o600 });
  }
}
