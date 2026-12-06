// Owns "when did this person last open this Pond's Memory" (`memory-seen.json` in the support dir) and the count of Duck
// entries added since. Must not touch the store's schema, count a person's own entries, or decide anything for a surface.
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../utils/json-file.js";
import type { NativeStore } from "./store.js";

/** The person on this Mac: the host's own routes are the Owner's. A Member's Mac keeps its own file under its own id. */
export const LOCAL_PERSON = "owner";

type SeenFile = Record<string, Record<string, number>>;

export class MemorySeen {
  private readonly file: string;

  constructor(
    supportDir: string,
    private readonly store: NativeStore,
    private readonly now: () => number = Date.now,
  ) {
    this.file = path.join(supportDir, "memory-seen.json");
  }

  private read(): SeenFile {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as SeenFile) : {};
    } catch {
      return {};
    }
  }

  /** When this person last opened this Pond's Memory (ms); -Infinity if never, so every Duck entry is new to them. */
  seenAt(pondId: string, person: string = LOCAL_PERSON): number {
    const since = this.read()[pondId]?.[person];
    return typeof since === "number" ? since : Number.NEGATIVE_INFINITY;
  }

  /** Duck-added entries written since this person last opened Memory (all of them if they never have). */
  unseen(pondId: string, person: string = LOCAL_PERSON): number {
    const since = this.read()[pondId]?.[person];
    const seenAt = typeof since === "number" ? since : Number.NEGATIVE_INFINITY;
    return this.store.notebookEntries(pondId).filter((e) => e.by.kind === "duck" && e.createdAt > seenAt).length;
  }

  /** Every Pond's count for one person, for `/state`. Ponds with nothing unseen are 0, never missing. */
  all(person: string = LOCAL_PERSON): Record<string, number> {
    const out: Record<string, number> = {};
    for (const p of this.store.listProjects()) out[p.id] = this.unseen(p.id, person);
    return out;
  }

  /** The person opened Memory: everything written so far is seen. */
  markSeen(pondId: string, person: string = LOCAL_PERSON): void {
    const all = this.read();
    all[pondId] = { ...all[pondId], [person]: this.now() };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file, all, { mode: 0o600 });
  }
}
